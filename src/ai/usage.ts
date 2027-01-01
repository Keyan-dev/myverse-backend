import type { PrismaClient } from '@prisma/client';
import { dateStringToPrismaDate, getLocalDateString } from '../utils/dates.js';
import { AiBudgetExceededError, type TokenUsage } from './types.js';

export type AiUsageDailyRecord = {
  date: Date;
  requests: number;
  inputTokens: number;
  outputTokens: number;
};

export interface AiUsageRepository {
  getByDate(date: Date): Promise<AiUsageDailyRecord | null>;
  incrementUsage(date: Date, usage: TokenUsage): Promise<AiUsageDailyRecord>;
}

export function createPrismaAiUsageRepository(prisma: PrismaClient): AiUsageRepository {
  return {
    getByDate: (date) => prisma.aiUsageDaily.findUnique({ where: { date } }),
    incrementUsage: (date, usage) =>
      prisma.aiUsageDaily.upsert({
        where: { date },
        update: {
          requests: { increment: 1 },
          inputTokens: { increment: usage.inputTokens },
          outputTokens: { increment: usage.outputTokens },
        },
        create: {
          date,
          requests: 1,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
        },
      }),
  };
}

export type AiBudgetConfig = {
  dailyRequestLimit: number;
  dailyTokenLimit: number;
  defaultTimeZone?: string;
  now?: () => Date;
};

export const MANUAL_FALLBACK_MESSAGE =
  'AI assistant is temporarily unavailable (daily usage budget or provider rate limit reached). Your saved data is safe — please use the manual screens to continue.';

export class AiBudgetGuard {
  private readonly timeZone: string;
  private readonly now: () => Date;

  constructor(
    private readonly repo: AiUsageRepository,
    private readonly config: AiBudgetConfig
  ) {
    this.timeZone = config.defaultTimeZone ?? 'Asia/Kolkata';
    this.now = config.now ?? (() => new Date());
  }

  private todayPrismaDate(): Date {
    return dateStringToPrismaDate(getLocalDateString(this.now(), this.timeZone));
  }

  async assertWithinBudget(): Promise<void> {
    const row = await this.repo.getByDate(this.todayPrismaDate());
    if (!row) return;
    if (row.requests >= this.config.dailyRequestLimit) {
      throw new AiBudgetExceededError(
        `Daily AI request limit reached (${row.requests}/${this.config.dailyRequestLimit})`
      );
    }
    const usedTokens = row.inputTokens + row.outputTokens;
    if (usedTokens >= this.config.dailyTokenLimit) {
      throw new AiBudgetExceededError(
        `Daily AI token limit reached (${usedTokens}/${this.config.dailyTokenLimit})`
      );
    }
  }

  async recordUsage(usage: TokenUsage): Promise<AiUsageDailyRecord> {
    return this.repo.incrementUsage(this.todayPrismaDate(), usage);
  }
}
