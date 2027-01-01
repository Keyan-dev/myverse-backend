import type { ActorSource, EntityType, JournalEntryType } from '@myverse/contracts';
import type { Prisma, PrismaClient } from '@prisma/client';

export type JournalEntryRecord = {
  id: string;
  ownerId: string;
  entryDate: Date;
  occurredAt: Date;
  title: string | null;
  content: string;
  entryType: JournalEntryType;
  mood: string | null;
  tags: string[];
  source: ActorSource;
  linkedType: EntityType | null;
  linkedId: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type DailySummaryRecord = {
  id: string;
  ownerId: string;
  summaryDate: Date;
  narrative: string;
  highlights: unknown;
  statsSnapshot: unknown;
  generatedByModel: string | null;
  editedByOwner: boolean;
  generatedAt: Date;
  createdAt: Date;
  updatedAt: Date;
};

export type JournalListFilter = {
  ownerId: string;
  fromDate?: Date;
  toDate?: Date;
  entryType?: JournalEntryType;
  tag?: string;
  q?: string;
  includeArchived?: boolean;
  limit?: number;
  offset?: number;
};

export interface JournalRepository {
  createEntry(data: {
    ownerId: string;
    entryDate: Date;
    occurredAt: Date;
    title?: string | null;
    content: string;
    entryType: JournalEntryType;
    mood?: string | null;
    tags: string[];
    source: ActorSource;
    linkedType?: EntityType | null;
    linkedId?: string | null;
  }): Promise<JournalEntryRecord>;
  findEntryById(ownerId: string, id: string): Promise<JournalEntryRecord | null>;
  updateEntry(
    ownerId: string,
    id: string,
    data: Partial<{
      entryDate: Date;
      occurredAt: Date;
      title: string | null;
      content: string;
      entryType: JournalEntryType;
      mood: string | null;
      tags: string[];
      linkedType: EntityType | null;
      linkedId: string | null;
      archivedAt: Date | null;
    }>
  ): Promise<JournalEntryRecord>;
  listEntries(filter: JournalListFilter): Promise<JournalEntryRecord[]>;

  upsertDailySummary(data: {
    ownerId: string;
    summaryDate: Date;
    narrative: string;
    highlights: unknown;
    statsSnapshot: unknown;
    generatedByModel?: string | null;
    editedByOwner: boolean;
    generatedAt: Date;
  }): Promise<DailySummaryRecord>;
  findDailySummaryByDate(ownerId: string, summaryDate: Date): Promise<DailySummaryRecord | null>;
  updateDailySummary(
    ownerId: string,
    summaryDate: Date,
    data: { narrative: string; highlights?: unknown; editedByOwner: boolean }
  ): Promise<DailySummaryRecord>;
  listDailySummaries(
    ownerId: string,
    filter?: { fromDate?: Date; toDate?: Date; q?: string; limit?: number }
  ): Promise<DailySummaryRecord[]>;
}

export function createPrismaJournalRepository(prisma: PrismaClient): JournalRepository {
  return {
    createEntry: (data) =>
      prisma.journalEntry.create({
        data: {
          ownerId: data.ownerId,
          entryDate: data.entryDate,
          occurredAt: data.occurredAt,
          title: data.title ?? null,
          content: data.content,
          entryType: data.entryType,
          mood: data.mood ?? null,
          tags: data.tags,
          source: data.source,
          linkedType: data.linkedType ?? null,
          linkedId: data.linkedId ?? null,
        },
      }) as Promise<JournalEntryRecord>,
    findEntryById: (ownerId, id) =>
      prisma.journalEntry.findFirst({ where: { id, ownerId } }) as Promise<JournalEntryRecord | null>,
    updateEntry: (_ownerId, id, data) =>
      prisma.journalEntry.update({ where: { id }, data }) as Promise<JournalEntryRecord>,
    listEntries: (filter) => {
      const term = filter.q?.trim();
      return prisma.journalEntry.findMany({
        where: {
          ownerId: filter.ownerId,
          ...(filter.includeArchived ? {} : { archivedAt: null }),
          ...(filter.entryType ? { entryType: filter.entryType } : {}),
          ...(filter.tag ? { tags: { has: filter.tag } } : {}),
          ...(filter.fromDate || filter.toDate
            ? {
                entryDate: {
                  ...(filter.fromDate ? { gte: filter.fromDate } : {}),
                  ...(filter.toDate ? { lte: filter.toDate } : {}),
                },
              }
            : {}),
          ...(term
            ? {
                OR: [
                  { title: { contains: term, mode: 'insensitive' } },
                  { content: { contains: term, mode: 'insensitive' } },
                  { tags: { has: term.toLowerCase() } },
                ],
              }
            : {}),
        },
        orderBy: [{ entryDate: 'desc' }, { occurredAt: 'asc' }],
        ...(filter.limit !== undefined ? { take: filter.limit } : {}),
        ...(filter.offset !== undefined ? { skip: filter.offset } : {}),
      }) as Promise<JournalEntryRecord[]>;
    },

    upsertDailySummary: (data) =>
      prisma.dailySummary.upsert({
        where: { summaryDate: data.summaryDate },
        update: {
          narrative: data.narrative,
          highlights: data.highlights as Prisma.InputJsonValue,
          statsSnapshot: data.statsSnapshot as Prisma.InputJsonValue,
          generatedByModel: data.generatedByModel ?? null,
          editedByOwner: data.editedByOwner,
          generatedAt: data.generatedAt,
        },
        create: {
          ownerId: data.ownerId,
          summaryDate: data.summaryDate,
          narrative: data.narrative,
          highlights: data.highlights as Prisma.InputJsonValue,
          statsSnapshot: data.statsSnapshot as Prisma.InputJsonValue,
          generatedByModel: data.generatedByModel ?? null,
          editedByOwner: data.editedByOwner,
          generatedAt: data.generatedAt,
        },
      }),
    findDailySummaryByDate: (ownerId, summaryDate) =>
      prisma.dailySummary.findFirst({ where: { ownerId, summaryDate } }),
    updateDailySummary: (_ownerId, summaryDate, data) =>
      prisma.dailySummary.update({
        where: { summaryDate },
        data: {
          narrative: data.narrative,
          editedByOwner: data.editedByOwner,
          ...(data.highlights !== undefined
            ? { highlights: data.highlights as Prisma.InputJsonValue }
            : {}),
        },
      }),
    listDailySummaries: (ownerId, filter = {}) => {
      const term = filter.q?.trim();
      return prisma.dailySummary.findMany({
        where: {
          ownerId,
          ...(filter.fromDate || filter.toDate
            ? {
                summaryDate: {
                  ...(filter.fromDate ? { gte: filter.fromDate } : {}),
                  ...(filter.toDate ? { lte: filter.toDate } : {}),
                },
              }
            : {}),
          ...(term ? { narrative: { contains: term, mode: 'insensitive' } } : {}),
        },
        orderBy: { summaryDate: 'desc' },
        ...(filter.limit !== undefined ? { take: filter.limit } : {}),
      });
    },
  };
}
