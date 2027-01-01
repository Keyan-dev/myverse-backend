export type AiDomain =
  | 'finance'
  | 'tasks'
  | 'documents'
  | 'assets'
  | 'insurance'
  | 'journal'
  | 'dashboard'
  | 'safety';

export type ChatRole = 'user' | 'assistant' | 'tool';

export type ChatMessage = {
  role: ChatRole;
  content: string;
  toolName?: string;
};

export type AiToolDefinition = {
  name: string;
  domain: AiDomain;
  description: string;
  inputSchema: Record<string, unknown>;
  execute: (args: Record<string, unknown>, ownerId: string) => Promise<unknown>;
};

export type AiToolCall = {
  name: string;
  args: Record<string, unknown>;
};

export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
};

export type LlmGenerateInput = {
  modelTier: 'fast' | 'strong';
  systemPrompt: string;
  messages: ChatMessage[];
  tools: Array<Pick<AiToolDefinition, 'name' | 'description' | 'inputSchema'>>;
};

export type LlmGenerateOutput = {
  reply: string;
  toolCalls: AiToolCall[];
  usage: TokenUsage;
  model: string;
};

export type DaySummaryPromptInput = {
  date: string;
  statsSnapshot: Record<string, unknown>;
  entries: Array<{ entryType: string; title: string | null; content: string; mood: string | null }>;
  completedTaskTitles: string[];
};

export type DaySummaryOutput = {
  narrative: string;
  highlights: string[];
  usage: TokenUsage;
  model: string;
};

export interface LlmProvider {
  readonly name: string;
  readonly modelFast: string;
  readonly modelStrong: string;
  readonly externalService: boolean;
  classifyDomains?(message: string): Promise<{ domains: AiDomain[]; usage: TokenUsage }>;
  generate(input: LlmGenerateInput): Promise<LlmGenerateOutput>;
  summarizeDay(input: DaySummaryPromptInput): Promise<DaySummaryOutput>;
}

export class AiRateLimitError extends Error {
  constructor(message = 'AI provider rate limit reached') {
    super(message);
    this.name = 'AiRateLimitError';
  }
}

export class AiBudgetExceededError extends Error {
  constructor(message = 'Daily AI usage budget reached') {
    super(message);
    this.name = 'AiBudgetExceededError';
  }
}
