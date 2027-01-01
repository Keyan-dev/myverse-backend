import type { ActorSource, EntityType, PendingActionStatus } from '@myverse/contracts';
import { conflict, notFound } from '../errors.js';
import { redactForAudit } from './redact.js';
import type { ActivityLogRecord, PendingActionRecord, SafetyRepository } from './repository.js';

export type PendingActionExecutor = (action: PendingActionRecord) => Promise<unknown>;
export type UndoHandler = (
  entry: ActivityLogRecord
) => Promise<{ restoredState: unknown | null }>;

export type SafetyConfig = {
  confirmThresholdMinor?: bigint;
  pendingTtlMs?: number;
  now?: () => Date;
};

const DEFAULT_CONFIRM_THRESHOLD_MINOR = 1_000_000n; // ₹10,000
const DEFAULT_PENDING_TTL_MS = 15 * 60 * 1000;

export class SafetyService {
  private readonly confirmThresholdMinor: bigint;
  private readonly pendingTtlMs: number;
  private readonly now: () => Date;
  private readonly executors = new Map<string, PendingActionExecutor>();
  private readonly undoHandlers = new Map<EntityType, UndoHandler>();

  constructor(
    private readonly repo: SafetyRepository,
    config: SafetyConfig = {}
  ) {
    this.confirmThresholdMinor = config.confirmThresholdMinor ?? DEFAULT_CONFIRM_THRESHOLD_MINOR;
    this.pendingTtlMs = config.pendingTtlMs ?? DEFAULT_PENDING_TTL_MS;
    this.now = config.now ?? (() => new Date());
  }

  registerExecutor(toolName: string, executor: PendingActionExecutor): void {
    this.executors.set(toolName, executor);
  }

  registerUndoHandler(entityType: EntityType, handler: UndoHandler): void {
    this.undoHandlers.set(entityType, handler);
  }

  shouldRequireConfirmation(
    source: ActorSource,
    opts: { destructive?: boolean; amountMinor?: bigint }
  ): boolean {
    if (source === 'MANUAL') return false;
    if (opts.destructive) return true;
    if (opts.amountMinor !== undefined && opts.amountMinor >= this.confirmThresholdMinor) {
      return true;
    }
    return false;
  }

  async recordActivity(input: {
    ownerId: string;
    source: ActorSource;
    action: string;
    entityType: EntityType;
    entityId: string;
    before?: unknown;
    after?: unknown;
  }) {
    const created = await this.repo.createActivityLog({
      ownerId: input.ownerId,
      source: input.source,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      before: input.before !== undefined ? redactForAudit(input.before) : null,
      after: input.after !== undefined ? redactForAudit(input.after) : null,
    });
    return this.toActivityDto(created);
  }

  async listActivity(ownerId: string, limit = 25, offset = 0) {
    const rows = await this.repo.listActivityLogs(ownerId, limit, offset);
    return rows.map((row) => this.toActivityDto(row));
  }

  async proposeAction(input: {
    ownerId: string;
    source: ActorSource;
    toolName: string;
    targetType: EntityType;
    targetId?: string | null;
    payload: unknown;
    summary: string;
  }) {
    const expiresAt = new Date(this.now().getTime() + this.pendingTtlMs);
    const created = await this.repo.createPendingAction({
      ownerId: input.ownerId,
      source: input.source,
      toolName: input.toolName,
      targetType: input.targetType,
      targetId: input.targetId ?? null,
      payload: redactForAudit(input.payload),
      summary: input.summary,
      expiresAt,
    });
    return this.toPendingDto(created);
  }

  async listPendingActions(ownerId: string, status?: PendingActionStatus) {
    await this.repo.expireOverduePendingActions(ownerId, this.now());
    const rows = await this.repo.listPendingActions(ownerId, status);
    return rows.map((row) => this.toPendingDto(row));
  }

  async confirmAction(ownerId: string, actionId: string) {
    const now = this.now();
    const action = await this.repo.findPendingActionById(ownerId, actionId);
    if (!action) throw notFound('Pending action not found');

    if (action.status !== 'PENDING') {
      throw conflict(`Pending action is already ${action.status.toLowerCase()}`);
    }

    if (action.expiresAt <= now) {
      await this.repo.updatePendingActionStatus(action.id, 'PENDING', 'EXPIRED', now);
      throw conflict('Pending action has expired');
    }

    const executor = this.executors.get(action.toolName);
    if (!executor) {
      throw conflict(`No executor registered for action "${action.toolName}"`);
    }

    const result = await executor(action);
    const transitioned = await this.repo.updatePendingActionStatus(
      action.id,
      'PENDING',
      'EXECUTED',
      now
    );
    if (!transitioned) {
      throw conflict('Pending action was already resolved');
    }

    await this.recordActivity({
      ownerId,
      source: action.source,
      action: `CONFIRM:${action.toolName}`,
      entityType: action.targetType,
      entityId: action.targetId ?? action.id,
      before: null,
      after: result,
    });

    return {
      action: this.toPendingDto({ ...action, status: 'EXECUTED', resolvedAt: now }),
      result: redactForAudit(result),
    };
  }

  async cancelAction(ownerId: string, actionId: string) {
    const now = this.now();
    const action = await this.repo.findPendingActionById(ownerId, actionId);
    if (!action) throw notFound('Pending action not found');
    if (action.status !== 'PENDING') {
      throw conflict(`Pending action is already ${action.status.toLowerCase()}`);
    }

    await this.repo.updatePendingActionStatus(action.id, 'PENDING', 'CANCELLED', now);
    await this.recordActivity({
      ownerId,
      source: 'MANUAL',
      action: `CANCEL:${action.toolName}`,
      entityType: 'PENDING_ACTION',
      entityId: action.id,
      before: { status: 'PENDING' },
      after: { status: 'CANCELLED' },
    });

    return this.toPendingDto({ ...action, status: 'CANCELLED', resolvedAt: now });
  }

  async undoActivity(ownerId: string, activityLogId: string) {
    const entry = await this.repo.findActivityLogById(ownerId, activityLogId);
    if (!entry) throw notFound('Activity log entry not found');
    if (entry.revertedByLogId !== null) {
      throw conflict('This activity entry has already been undone');
    }

    const handler = this.undoHandlers.get(entry.entityType);
    if (!handler) {
      throw conflict(`Undo is not supported for ${entry.entityType}`);
    }

    const { restoredState } = await handler(entry);
    const undoLog = await this.recordActivity({
      ownerId,
      source: 'MANUAL',
      action: `UNDO:${entry.action}`,
      entityType: entry.entityType,
      entityId: entry.entityId,
      before: entry.after,
      after: restoredState,
    });

    await this.repo.markActivityReverted(entry.id, undoLog.id);
    return { undoneLogId: entry.id, undoLog };
  }

  private toPendingDto(row: PendingActionRecord) {
    return {
      id: row.id,
      source: row.source,
      toolName: row.toolName,
      targetType: row.targetType,
      targetId: row.targetId,
      summary: row.summary,
      status: row.status,
      expiresAt: row.expiresAt.toISOString(),
      resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private toActivityDto(row: ActivityLogRecord) {
    return {
      id: row.id,
      source: row.source,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      before: row.before,
      after: row.after,
      revertedByLogId: row.revertedByLogId,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
