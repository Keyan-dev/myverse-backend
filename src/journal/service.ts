import type {
  ActorSource,
  CreateJournalEntry,
  DailySummaryStatsSnapshot,
  UpdateDailySummary,
  UpdateJournalEntry,
} from '@myverse/contracts';
import { conflict, notFound } from '../errors.js';
import type { FinanceService } from '../finance/service.js';
import type { SafetyService } from '../safety/service.js';
import type { TasksService } from '../tasks/service.js';
import {
  dateStringToPrismaDate,
  getLocalDateString,
  getLocalDayUtcRange,
  prismaDateToDateString,
} from '../utils/dates.js';
import type { DailySummaryRecord, JournalEntryRecord, JournalRepository } from './repository.js';

export type JournalServiceConfig = {
  financeService?: FinanceService;
  tasksService?: TasksService;
  defaultCurrency?: string;
  defaultTimeZone?: string;
  now?: () => Date;
};

export class JournalService {
  private readonly defaultCurrency: string;
  private readonly defaultTimeZone: string;
  private readonly now: () => Date;
  private readonly financeService?: FinanceService;
  private readonly tasksService?: TasksService;

  constructor(
    private readonly repo: JournalRepository,
    private readonly safetyService: SafetyService,
    config: JournalServiceConfig = {}
  ) {
    this.financeService = config.financeService;
    this.tasksService = config.tasksService;
    this.defaultCurrency = (config.defaultCurrency ?? 'INR').toUpperCase();
    this.defaultTimeZone = config.defaultTimeZone ?? 'Asia/Kolkata';
    this.now = config.now ?? (() => new Date());

    this.safetyService.registerUndoHandler('JOURNAL_ENTRY', async (entry) => {
      if (entry.action === 'ARCHIVE') {
        const restored = await this.repo.updateEntry(entry.ownerId, entry.entityId, {
          archivedAt: null,
        });
        return { restoredState: this.toEntryDto(restored) };
      }
      if (entry.action === 'CREATE') {
        const archived = await this.repo.updateEntry(entry.ownerId, entry.entityId, {
          archivedAt: this.now(),
        });
        return { restoredState: this.toEntryDto(archived) };
      }
      throw conflict(`Undo not supported for journal entry action "${entry.action}"`);
    });
  }

  async createEntry(
    ownerId: string,
    input: CreateJournalEntry,
    source: ActorSource = 'MANUAL'
  ) {
    const occurredAt = input.occurredAt ? new Date(input.occurredAt) : this.now();
    const entryDateStr = input.entryDate ?? getLocalDateString(occurredAt, this.defaultTimeZone);

    const created = await this.repo.createEntry({
      ownerId,
      entryDate: dateStringToPrismaDate(entryDateStr),
      occurredAt,
      title: input.title ?? null,
      content: input.content,
      entryType: input.entryType,
      mood: input.mood ?? null,
      tags: [...new Set(input.tags)],
      source,
      linkedType: input.linkedType ?? null,
      linkedId: input.linkedId ?? null,
    });
    const dto = this.toEntryDto(created);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'CREATE',
      entityType: 'JOURNAL_ENTRY',
      entityId: created.id,
      after: dto,
    });
    return dto;
  }

  async updateEntry(
    ownerId: string,
    id: string,
    input: UpdateJournalEntry,
    source: ActorSource = 'MANUAL'
  ) {
    const existing = await this.repo.findEntryById(ownerId, id);
    if (!existing) throw notFound('Journal entry not found');

    const updated = await this.repo.updateEntry(ownerId, id, {
      ...(input.entryDate !== undefined
        ? { entryDate: dateStringToPrismaDate(input.entryDate) }
        : {}),
      ...(input.occurredAt !== undefined ? { occurredAt: new Date(input.occurredAt) } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.content !== undefined ? { content: input.content } : {}),
      ...(input.entryType !== undefined ? { entryType: input.entryType } : {}),
      ...(input.mood !== undefined ? { mood: input.mood } : {}),
      ...(input.tags !== undefined ? { tags: [...new Set(input.tags)] } : {}),
      ...(input.linkedType !== undefined ? { linkedType: input.linkedType } : {}),
      ...(input.linkedId !== undefined ? { linkedId: input.linkedId } : {}),
    });
    const dto = this.toEntryDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'UPDATE',
      entityType: 'JOURNAL_ENTRY',
      entityId: id,
      before: this.toEntryDto(existing),
      after: dto,
    });
    return dto;
  }

  async archiveEntry(ownerId: string, id: string, source: ActorSource = 'MANUAL') {
    const existing = await this.repo.findEntryById(ownerId, id);
    if (!existing) throw notFound('Journal entry not found');
    const updated = await this.repo.updateEntry(ownerId, id, { archivedAt: this.now() });
    const dto = this.toEntryDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'ARCHIVE',
      entityType: 'JOURNAL_ENTRY',
      entityId: id,
      before: this.toEntryDto(existing),
      after: dto,
    });
    return dto;
  }

  async listEntries(
    ownerId: string,
    query: {
      from?: string;
      to?: string;
      entryType?: JournalEntryRecord['entryType'];
      tag?: string;
      q?: string;
      includeArchived?: boolean;
      limit?: number;
      offset?: number;
    } = {}
  ) {
    const rows = await this.repo.listEntries({
      ownerId,
      fromDate: query.from ? dateStringToPrismaDate(query.from) : undefined,
      toDate: query.to ? dateStringToPrismaDate(query.to) : undefined,
      entryType: query.entryType,
      tag: query.tag,
      q: query.q,
      includeArchived: query.includeArchived,
      limit: query.limit,
      offset: query.offset,
    });
    return rows.map((row) => this.toEntryDto(row));
  }

  async getDayView(ownerId: string, dateStr?: string) {
    const targetDate = dateStr ?? getLocalDateString(this.now(), this.defaultTimeZone);
    const prismaDate = dateStringToPrismaDate(targetDate);
    const { startUtc, endUtcExclusive } = getLocalDayUtcRange(targetDate, this.defaultTimeZone);

    const [entryRows, summaryRow, financeDaily, allTasks, allReminders] = await Promise.all([
      this.repo.listEntries({
        ownerId,
        fromDate: prismaDate,
        toDate: prismaDate,
        includeArchived: false,
      }),
      this.repo.findDailySummaryByDate(ownerId, prismaDate),
      this.financeService
        ? this.financeService.getDailySummary(ownerId, targetDate)
        : Promise.resolve(null),
      this.tasksService ? this.tasksService.listTasks(ownerId) : Promise.resolve([]),
      this.tasksService ? this.tasksService.listReminders(ownerId) : Promise.resolve([]),
    ]);

    const completedTasks = allTasks.filter((t) => {
      if (!t.completedAt) return false;
      const ms = new Date(t.completedAt).getTime();
      return ms >= startUtc.getTime() && ms < endUtcExclusive.getTime();
    });

    const remindersDue = allReminders.filter((r) => {
      const ms = new Date(r.dueAt).getTime();
      return ms >= startUtc.getTime() && ms < endUtcExclusive.getTime();
    });

    const statsSnapshot: DailySummaryStatsSnapshot = {
      date: targetDate,
      currency: financeDaily?.currency ?? this.defaultCurrency,
      totalExpenseMinor: financeDaily?.totalExpenseMinor ?? '0',
      totalIncomeMinor: financeDaily?.totalIncomeMinor ?? '0',
      expenseCount: financeDaily?.expenseCount ?? 0,
      completedTaskCount: completedTasks.length,
      dueReminderCount: remindersDue.length,
      journalEntryCount: entryRows.length,
    };

    const entries = [...entryRows]
      .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
      .map((row) => this.toEntryDto(row));

    return {
      date: targetDate,
      entries,
      finance: financeDaily,
      completedTasks,
      remindersDue,
      statsSnapshot,
      summary: summaryRow ? this.toSummaryDto(summaryRow) : null,
    };
  }

  async getDailySummary(ownerId: string, dateStr: string) {
    const row = await this.repo.findDailySummaryByDate(ownerId, dateStringToPrismaDate(dateStr));
    if (!row) return null;
    return this.toSummaryDto(row);
  }

  async saveGeneratedSummary(
    ownerId: string,
    input: {
      date: string;
      narrative: string;
      highlights: string[];
      statsSnapshot: DailySummaryStatsSnapshot;
      generatedByModel: string | null;
      source?: ActorSource;
    }
  ) {
    const summaryDate = dateStringToPrismaDate(input.date);
    const existing = await this.repo.findDailySummaryByDate(ownerId, summaryDate);
    const saved = await this.repo.upsertDailySummary({
      ownerId,
      summaryDate,
      narrative: input.narrative,
      highlights: input.highlights,
      statsSnapshot: input.statsSnapshot,
      generatedByModel: input.generatedByModel,
      editedByOwner: false,
      generatedAt: this.now(),
    });
    const dto = this.toSummaryDto(saved);
    await this.safetyService.recordActivity({
      ownerId,
      source: input.source ?? 'AI_AGENT',
      action: existing ? 'REGENERATE_SUMMARY' : 'GENERATE_SUMMARY',
      entityType: 'DAILY_SUMMARY',
      entityId: saved.id,
      before: existing ? this.toSummaryDto(existing) : null,
      after: dto,
    });
    return dto;
  }

  async updateSummary(
    ownerId: string,
    dateStr: string,
    input: UpdateDailySummary,
    source: ActorSource = 'MANUAL'
  ) {
    const summaryDate = dateStringToPrismaDate(dateStr);
    const existing = await this.repo.findDailySummaryByDate(ownerId, summaryDate);
    if (!existing) throw notFound('Daily summary not found for that date');

    const updated = await this.repo.updateDailySummary(ownerId, summaryDate, {
      narrative: input.narrative,
      ...(input.highlights !== undefined ? { highlights: input.highlights } : {}),
      editedByOwner: true,
    });
    const dto = this.toSummaryDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'UPDATE',
      entityType: 'DAILY_SUMMARY',
      entityId: updated.id,
      before: this.toSummaryDto(existing),
      after: dto,
    });
    return dto;
  }

  async listSummaries(
    ownerId: string,
    query: { from?: string; to?: string; q?: string; limit?: number } = {}
  ) {
    const rows = await this.repo.listDailySummaries(ownerId, {
      fromDate: query.from ? dateStringToPrismaDate(query.from) : undefined,
      toDate: query.to ? dateStringToPrismaDate(query.to) : undefined,
      q: query.q,
      limit: query.limit,
    });
    return rows.map((row) => this.toSummaryDto(row));
  }

  private toEntryDto(row: JournalEntryRecord) {
    return {
      id: row.id,
      entryDate: prismaDateToDateString(row.entryDate),
      occurredAt: row.occurredAt.toISOString(),
      title: row.title,
      content: row.content,
      entryType: row.entryType,
      mood: row.mood,
      tags: row.tags,
      source: row.source,
      linkedType: row.linkedType,
      linkedId: row.linkedId,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toSummaryDto(row: DailySummaryRecord) {
    return {
      id: row.id,
      summaryDate: prismaDateToDateString(row.summaryDate),
      narrative: row.narrative,
      highlights: Array.isArray(row.highlights) ? (row.highlights as string[]) : [],
      statsSnapshot: row.statsSnapshot as DailySummaryStatsSnapshot,
      generatedByModel: row.generatedByModel,
      editedByOwner: row.editedByOwner,
      generatedAt: row.generatedAt.toISOString(),
    };
  }
}
