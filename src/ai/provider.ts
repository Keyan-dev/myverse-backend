import { ai, ax, type AxAIOpenAIModel } from '@ax-llm/ax';
import {
  type AiDomain,
  AiRateLimitError,
  type DaySummaryOutput,
  type DaySummaryPromptInput,
  type LlmGenerateInput,
  type LlmGenerateOutput,
  type LlmProvider,
} from './types.js';

export type ProviderFactoryConfig = {
  provider: 'groq' | 'openai-compatible' | 'local-ollama';
  apiKey?: string;
  apiUrl?: string;
  modelFast?: string;
  modelStrong?: string;
};

const ALL_DOMAINS: AiDomain[] = [
  'finance',
  'tasks',
  'documents',
  'assets',
  'insurance',
  'journal',
  'dashboard',
  'safety',
];

function isRateLimitError(err: unknown): boolean {
  if (err instanceof AiRateLimitError) return true;
  if (!err || typeof err !== 'object') return false;
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number; statusCode?: number }).status ?? (err as { statusCode?: number }).statusCode;
  return status === 429 || /\b429\b|rate.?limit/i.test(msg);
}

/**
 * Provider-agnostic Ax LLM adapter supporting Groq (default), OpenAI-compatible gateways,
 * and local Ollama (externalService = false).
 */
export function createAxProvider(config: ProviderFactoryConfig): LlmProvider {
  const modelFast =
    config.modelFast ??
    (config.provider === 'local-ollama' ? 'llama3.2:3b' : 'llama-3.1-8b-instant');
  const modelStrong =
    config.modelStrong ??
    (config.provider === 'local-ollama' ? 'llama3.1:8b' : 'openai/gpt-oss-120b');
  const externalService = config.provider !== 'local-ollama';

  const makeClient = (model: string) => {
    if (config.provider === 'groq') {
      if (!config.apiKey) {
        throw new Error('GROQ_API_KEY is required when LLM_PROVIDER=groq');
      }
      return ai({
        name: 'groq',
        apiKey: config.apiKey,
        config: { model },
      });
    }
    return ai({
      name: 'openai',
      apiKey: config.apiKey || 'local-unused',
      apiURL: config.apiUrl || (config.provider === 'local-ollama' ? 'http://127.0.0.1:11434/v1' : undefined),
      config: { model: model as AxAIOpenAIModel },
    });
  };

  const fastClient = makeClient(modelFast);
  const strongClient = makeClient(modelStrong);

  const classifySig = ax(
    'userMessage:string -> domains:string[] "One or two matching domains from: finance, tasks, documents, assets, insurance, journal, dashboard, safety"'
  );
  const planSig = ax(
    'systemPrompt:string, conversation:string, availableTools:string -> reply:string "Helpful grounded reply; ask a concise follow-up if required fields are missing", toolCallsJson:string "JSON array of {name,args} tool calls using only availableTools, or []"'
  );
  const summarySig = ax(
    'journalDate:string, exactStatsJson:string, journalEntries:string, completedTasks:string -> narrative:string "Concise warm diary summary using ONLY the exact provided stats and entries", highlights:string[] "Short bullet highlights"'
  );

  return {
    name: config.provider,
    modelFast,
    modelStrong,
    externalService,

    async classifyDomains(message: string) {
      try {
        const res = await classifySig.forward(fastClient, { userMessage: message });
        const raw = Array.isArray(res.domains) ? res.domains : [];
        const valid = raw
          .map((d) => String(d).trim().toLowerCase() as AiDomain)
          .filter((d) => ALL_DOMAINS.includes(d));
        return {
          domains: valid.length > 0 ? valid.slice(0, 2) : ['dashboard'],
          usage: { inputTokens: 0, outputTokens: 0 },
        };
      } catch (err) {
        if (isRateLimitError(err)) throw new AiRateLimitError();
        throw err;
      }
    },

    async generate(input: LlmGenerateInput): Promise<LlmGenerateOutput> {
      const client = input.modelTier === 'strong' ? strongClient : fastClient;
      const model = input.modelTier === 'strong' ? modelStrong : modelFast;
      try {
        const res = await planSig.forward(client, {
          systemPrompt: input.systemPrompt,
          conversation: input.messages.map((m) => `${m.role}: ${m.content}`).join('\n'),
          availableTools: JSON.stringify(input.tools),
        });
        let toolCalls: LlmGenerateOutput['toolCalls'] = [];
        try {
          const parsed = JSON.parse(String(res.toolCallsJson || '[]')) as unknown;
          if (Array.isArray(parsed)) {
            toolCalls = parsed.filter(
              (c): c is { name: string; args: Record<string, unknown> } =>
                Boolean(c) &&
                typeof c === 'object' &&
                typeof (c as { name?: unknown }).name === 'string' &&
                typeof (c as { args?: unknown }).args === 'object' &&
                (c as { args?: unknown }).args !== null
            );
          }
        } catch {
          toolCalls = [];
        }
        return {
          reply: String(res.reply ?? '').trim(),
          toolCalls,
          usage: { inputTokens: 0, outputTokens: 0 },
          model,
        };
      } catch (err) {
        if (isRateLimitError(err)) throw new AiRateLimitError();
        throw err;
      }
    },

    async summarizeDay(input: DaySummaryPromptInput): Promise<DaySummaryOutput> {
      try {
        const res = await summarySig.forward(strongClient, {
          journalDate: input.date,
          exactStatsJson: JSON.stringify(input.statsSnapshot),
          journalEntries: input.entries
            .map((e) => `[${e.entryType}] ${e.title ? `${e.title}: ` : ''}${e.content}${e.mood ? ` (mood: ${e.mood})` : ''}`)
            .join('\n') || 'No diary entries recorded.',
          completedTasks: input.completedTaskTitles.join('; ') || 'None',
        });
        return {
          narrative: String(res.narrative ?? '').trim(),
          highlights: Array.isArray(res.highlights) ? res.highlights.map((h) => String(h)) : [],
          usage: { inputTokens: 0, outputTokens: 0 },
          model: modelStrong,
        };
      } catch (err) {
        if (isRateLimitError(err)) throw new AiRateLimitError();
        throw err;
      }
    },
  };
}
