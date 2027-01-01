import type { ActorSource, EntityType, PendingActionStatus } from '@myverse/contracts';
import type { Prisma, PrismaClient } from '@prisma/client';

export type PendingActionRecord = {
  id: string;
  ownerId: string;
  source: ActorSource;
  toolName: string;
  targetType: EntityType;
  targetId: string | null;
  payload: unknown;
  summary: string;
  status: PendingActionStatus;
  expiresAt: Date;
  resolvedAt: Date | null;
  createdAt: Date;
};

export type ActivityLogRecord = {
  id: string;
  ownerId: string;
  source: ActorSource;
  action: string;
  entityType: EntityType;
  entityId: string;
  before: unknown | null;
  after: unknown | null;
  revertedByLogId: string | null;
  createdAt: Date;
};

export interface SafetyRepository {
  createPendingAction(data: {
    ownerId: string;
    source: ActorSource;
    toolName: string;
    targetType: EntityType;
    targetId?: string | null;
    payload: unknown;
    summary: string;
    expiresAt: Date;
  }): Promise<PendingActionRecord>;
  findPendingActionById(ownerId: string, id: string): Promise<PendingActionRecord | null>;
  listPendingActions(ownerId: string, status?: PendingActionStatus): Promise<PendingActionRecord[]>;
  updatePendingActionStatus(
    id: string,
    expectedStatus: PendingActionStatus,
    nextStatus: PendingActionStatus,
    resolvedAt: Date
  ): Promise<boolean>;
  expireOverduePendingActions(ownerId: string, now: Date): Promise<number>;

  createActivityLog(data: {
    ownerId: string;
    source: ActorSource;
    action: string;
    entityType: EntityType;
    entityId: string;
    before: unknown | null;
    after: unknown | null;
  }): Promise<ActivityLogRecord>;
  findActivityLogById(ownerId: string, id: string): Promise<ActivityLogRecord | null>;
  listActivityLogs(ownerId: string, limit: number, offset: number): Promise<ActivityLogRecord[]>;
  markActivityReverted(id: string, revertedByLogId: string): Promise<boolean>;
}

export function createPrismaSafetyRepository(prisma: PrismaClient): SafetyRepository {
  return {
    createPendingAction: async (data) => {
      const created = await prisma.pendingAction.create({
        data: {
          ownerId: data.ownerId,
          source: data.source,
          toolName: data.toolName,
          targetType: data.targetType,
          targetId: data.targetId ?? null,
          payload: data.payload as Prisma.InputJsonValue,
          summary: data.summary,
          expiresAt: data.expiresAt,
        },
      });
      return created as unknown as PendingActionRecord;
    },
    findPendingActionById: async (ownerId, id) => {
      const row = await prisma.pendingAction.findFirst({ where: { id, ownerId } });
      return (row as unknown as PendingActionRecord) ?? null;
    },
    listPendingActions: async (ownerId, status) => {
      const rows = await prisma.pendingAction.findMany({
        where: { ownerId, ...(status ? { status } : {}) },
        orderBy: { createdAt: 'desc' },
      });
      return rows as unknown as PendingActionRecord[];
    },
    async updatePendingActionStatus(id, expectedStatus, nextStatus, resolvedAt) {
      const updated = await prisma.pendingAction.updateMany({
        where: { id, status: expectedStatus },
        data: { status: nextStatus, resolvedAt },
      });
      return updated.count === 1;
    },
    async expireOverduePendingActions(ownerId, now) {
      const updated = await prisma.pendingAction.updateMany({
        where: { ownerId, status: 'PENDING', expiresAt: { lte: now } },
        data: { status: 'EXPIRED', resolvedAt: now },
      });
      return updated.count;
    },

    createActivityLog: async (data) => {
      const created = await prisma.activityLog.create({
        data: {
          ownerId: data.ownerId,
          source: data.source,
          action: data.action,
          entityType: data.entityType,
          entityId: data.entityId,
          before: (data.before ?? undefined) as Prisma.InputJsonValue | undefined,
          after: (data.after ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
      return created as unknown as ActivityLogRecord;
    },
    findActivityLogById: async (ownerId, id) => {
      const row = await prisma.activityLog.findFirst({ where: { id, ownerId } });
      return (row as unknown as ActivityLogRecord) ?? null;
    },
    listActivityLogs: async (ownerId, limit, offset) => {
      const rows = await prisma.activityLog.findMany({
        where: { ownerId },
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      });
      return rows as unknown as ActivityLogRecord[];
    },
    async markActivityReverted(id, revertedByLogId) {
      const updated = await prisma.activityLog.updateMany({
        where: { id, revertedByLogId: null },
        data: { revertedByLogId },
      });
      return updated.count === 1;
    },
  };
}
