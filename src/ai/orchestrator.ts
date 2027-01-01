import { getLocalDateString } from '../utils/dates.js';
import { classifyDomainsFast, selectToolsForDomains, trimConversationHistory } from './domainRouter.js';
import {
  AiBudgetExceededError,
  type AiDomain,
  AiRateLimitError,
  type AiToolDefinition,
  type ChatMessage,
  type DaySummaryPromptInput,
  type LlmProvider,
} from './types.js';
import { type AiBudgetGuard, MANUAL_FALLBACK_MESSAGE } from './usage.js';

export type AiOrchestratorConfig = {
  maxHistoryTurns?: number;
  systemPrompt?: string;
};

const DEFAULT_SYSTEM_PROMPT = [
  'You are Verse AI inside MyVerse, a private single-owner personal life assistant.',
  'Never invent personal facts, amounts, dates, or document details.',
  'Never claim an action succeeded unless the tool output confirms persistence.',
  'Ask a concise follow-up question when required details are missing (e.g. amount for a new expense).',
  'When the user says "today", "my day", or omits a date for a summary/query, use today\'s date provided below without asking.',
  'Always propose confirmation before deleting/archiving records or replacing documents.',
].join(' ');

function summarizeToolOutcome(outcome: ExecutedToolOutcome): string | null {
  if (!outcome.ok || !outcome.result || typeof outcome.result !== 'object') return null;
  const r = outcome.result as Record<string, unknown>;
  if (r.requiresConfirmation) {
    return typeof r.summary === 'string'
      ? `Confirmation required: ${r.summary}`
      : 'Please confirm this action below before it runs.';
  }
  if (outcome.name === 'finance.daily_summary' && typeof r.formattedTotalExpense === 'string') {
    const count = typeof r.expenseCount === 'number' ? r.expenseCount : 0;
    return `Total spent on ${String(r.date ?? 'today')}: ${r.formattedTotalExpense} (${count} ${count === 1 ? 'expense' : 'expenses'}).`;
  }
  if (outcome.name === 'finance.add_transaction' && typeof r.formattedAmount === 'string') {
    return `Saved ${r.formattedAmount}${r.note ? ` (${String(r.note)})` : ''}.`;
  }
  if (outcome.name === 'journal.summarize_day' && r.summary && typeof r.summary === 'object') {
    const s = r.summary as Record<string, unknown>;
    return typeof s.narrative === 'string' ? s.narrative : null;
  }
  return null;
}

export type ExecutedToolOutcome = {
  name: string;
  ok: boolean;
  result?: unknown;
  error?: string;
};

export type OrchestratorResult = {
  reply: string;
  toolResults: ExecutedToolOutcome[];
  routedDomains: AiDomain[];
  externalService: boolean;
  providerName: string;
  modelUsed: string | null;
  manualFallback: boolean;
};

export class AiOrchestrator {
  private readonly maxHistoryTurns: number;
  private readonly systemPrompt: string;
  private readonly tools: AiToolDefinition[];

  constructor(
    private readonly provider: LlmProvider,
    private readonly budgetGuard: AiBudgetGuard,
    tools: AiToolDefinition[],
    config: AiOrchestratorConfig = {}
  ) {
    this.tools = tools;
    this.maxHistoryTurns = config.maxHistoryTurns ?? 6;
    this.systemPrompt = config.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;
  }

  async handleChat(ownerId: string, messages: ChatMessage[]): Promise<OrchestratorResult> {
    const trimmed = trimConversationHistory(messages, this.maxHistoryTurns);
    const latestUserText =
      [...trimmed].reverse().find((m) => m.role === 'user')?.content ?? '';

    let routedDomains = classifyDomainsFast(latestUserText);

    try {
      await this.budgetGuard.assertWithinBudget();

      if (routedDomains.length === 0 && this.provider.classifyDomains) {
        const cls = await this.provider.classifyDomains(latestUserText);
        routedDomains = cls.domains;
        await this.budgetGuard.recordUsage(cls.usage);
        await this.budgetGuard.assertWithinBudget();
      }
      if (routedDomains.length === 0) {
        routedDomains = ['dashboard'];
      }

      const scopedTools = selectToolsForDomains(this.tools, routedDomains);
      const modelTier: 'fast' | 'strong' =
        routedDomains.length > 1 || routedDomains.includes('journal') ? 'strong' : 'fast';

      const todayIst = getLocalDateString(new Date(), 'Asia/Kolkata');
      const systemPromptWithDate = `${this.systemPrompt} Today's local date is ${todayIst} (timezone Asia/Kolkata, currency INR).`;

      const llmOut = await this.provider.generate({
        modelTier,
        systemPrompt: systemPromptWithDate,
        messages: trimmed,
        tools: scopedTools.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })),
      });

      await this.budgetGuard.recordUsage(llmOut.usage);

      const toolResults: ExecutedToolOutcome[] = [];
      let anyFailure = false;

      for (const call of llmOut.toolCalls) {
        const tool = scopedTools.find((t) => t.name === call.name);
        if (!tool) {
          anyFailure = true;
          toolResults.push({
            name: call.name,
            ok: false,
            error: `Tool "${call.name}" is not allowed in the current context.`,
          });
          continue;
        }
        try {
          const result = await tool.execute(call.args, ownerId);
          toolResults.push({ name: call.name, ok: true, result });
        } catch (err) {
          anyFailure = true;
          toolResults.push({
            name: call.name,
            ok: false,
            error: err instanceof Error ? err.message : 'Action failed during persistence',
          });
        }
      }

      // Honest failure reporting: never return an optimistic "saved" claim when a tool failed.
      let finalReply: string;
      if (anyFailure) {
        finalReply = `One or more actions could not be completed: ${toolResults
          .filter((r) => !r.ok)
          .map((r) => `${r.name} (${r.error})`)
          .join('; ')}. Nothing unconfirmed was saved.`;
      } else {
        const groundedSummaries = toolResults
          .map(summarizeToolOutcome)
          .filter((s): s is string => Boolean(s));
        const looksLikePreamble = /^(let me|i['’]?ll|i will|fetching|retrieving|checking)\b/i.test(
          llmOut.reply.trim()
        );
        if (groundedSummaries.length > 0 && (looksLikePreamble || !llmOut.reply.trim())) {
          finalReply = groundedSummaries.join('\n');
        } else {
          finalReply = llmOut.reply;
        }
      }

      return {
        reply: finalReply,
        toolResults,
        routedDomains,
        externalService: this.provider.externalService,
        providerName: this.provider.name,
        modelUsed: llmOut.model,
        manualFallback: false,
      };
    } catch (err) {
      if (err instanceof AiBudgetExceededError || err instanceof AiRateLimitError) {
        return {
          reply: MANUAL_FALLBACK_MESSAGE,
          toolResults: [],
          routedDomains,
          externalService: this.provider.externalService,
          providerName: this.provider.name,
          modelUsed: null,
          manualFallback: true,
        };
      }
      throw err;
    }
  }

  async generateDailySummary(input: DaySummaryPromptInput) {
    await this.budgetGuard.assertWithinBudget();
    const result = await this.provider.summarizeDay(input);
    await this.budgetGuard.recordUsage(result.usage);
    return {
      ...result,
      externalService: this.provider.externalService,
      providerName: this.provider.name,
    };
  }
}
