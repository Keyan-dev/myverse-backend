import type { AiDomain, AiToolDefinition, ChatMessage } from './types.js';

const DOMAIN_RULES: Array<{ domain: AiDomain; pattern: RegExp }> = [
  {
    domain: 'finance',
    pattern:
      /\b(spent|spend|expense|expenses|salary|income|paid|pay|lunch|dinner|breakfast|coffee|petrol|fuel|rent|bill|bills|emi|debt|debts|loan|budget|rupee|rupees|inr|₹|money|transaction)\b/i,
  },
  {
    domain: 'tasks',
    pattern: /\b(task|tasks|todo|to-do|remind|reminder|reminders|due|deadline|complete|completed|finish|finished)\b/i,
  },
  {
    domain: 'documents',
    pattern: /\b(document|documents|doc|docs|pdf|receipt|certificate|rc|license|passport|upload|file|files|vault)\b/i,
  },
  {
    domain: 'assets',
    pattern: /\b(bike|car|laptop|phone|asset|assets|service|serviced|servicing|maintenance|repair|warranty)\b/i,
  },
  {
    domain: 'insurance',
    pattern: /\b(insurance|policy|policies|premium|coverage|insurer|expire|expires|expiry|renew|renewal)\b/i,
  },
  {
    domain: 'journal',
    pattern: /\b(diary|journal|event|events|today|happened|summary|summarize|reflect|reflection|mood|note|notes|milestone|log my day)\b/i,
  },
  {
    domain: 'dashboard',
    pattern: /\b(dashboard|overview|status|search|find|show everything|full picture)\b/i,
  },
  {
    domain: 'safety',
    pattern: /\b(delete|remove|archive|replace|undo|revert|confirm|cancel|pending|activity|history)\b/i,
  },
];

/**
 * Stage 1 zero-token keyword classifier. Keeps routine requests off extra LLM calls.
 */
export function classifyDomainsFast(message: string): AiDomain[] {
  const matched = new Set<AiDomain>();
  for (const rule of DOMAIN_RULES) {
    if (rule.pattern.test(message)) {
      matched.add(rule.domain);
    }
  }
  return [...matched];
}

/**
 * Filters tool definitions down to only the routed domain(s) (plus safety if mutations may happen).
 */
export function selectToolsForDomains(
  allTools: AiToolDefinition[],
  domains: AiDomain[]
): AiToolDefinition[] {
  const allowed = new Set<AiDomain>(domains.length > 0 ? domains : ['dashboard']);
  return allTools.filter((tool) => allowed.has(tool.domain));
}

/**
 * Keeps only the most recent `maxTurns` messages so external LLM context stays minimal and cheap.
 */
export function trimConversationHistory(messages: ChatMessage[], maxTurns = 6): ChatMessage[] {
  if (maxTurns <= 0) return [];
  if (messages.length <= maxTurns) return [...messages];
  return messages.slice(messages.length - maxTurns);
}
