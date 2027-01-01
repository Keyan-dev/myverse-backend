import type {
  ActorSource,
  CreateReminder,
  CreateTask,
  UpdateTask,
} from '@myverse/contracts';
import { badRequest, notFound } from '../errors.js';
import type { SafetyService } from '../safety/service.js';
import {
  computeNextDueDate,
  getLocalDateString,
  localMidnightToUtc,
} from '../utils/dates.js';
import type { ReminderRecord, TaskRecord, TasksRepository } from './repository.js';

export type TasksServiceConfig = {
  defaultTimeZone?: string;
  now?: () => Date;
};

export class TasksService {
  private readonly defaultTimeZone: string;
  private readonly now: () => Date;

  constructor(
    private readonly repo: TasksRepository,
    private readonly safetyService: SafetyService,
    config: TasksServiceConfig = {}
  ) {
    this.defaultTimeZone = config.defaultTimeZone ?? 'Asia/Kolkata';
    this.now = config.now ?? (() => new Date());

    this.safetyService.registerUndoHandler('TASK', async (entry) => {
      if (entry.action === 'CREATE') {
        const archived = await this.repo.updateTask(entry.ownerId, entry.entityId, {
          archivedAt: this.now(),
        });
        return { restoredState: this.toTaskDto(archived) };
      }
      if (entry.action === 'ARCHIVE') {
        const restored = await this.repo.updateTask(entry.ownerId, entry.entityId, {
          archivedAt: null,
        });
        return { restoredState: this.toTaskDto(restored) };
      }
      if (entry.before && typeof entry.before === 'object') {
        const prev = entry.before as Record<string, unknown>;
        const restored = await this.repo.updateTask(entry.ownerId, entry.entityId, {
          title: String(prev.title),
          notes: (prev.notes as string | null | undefined) ?? null,
          priority: prev.priority as TaskRecord['priority'],
          status: prev.status as TaskRecord['status'],
          dueAt: prev.dueAt ? new Date(String(prev.dueAt)) : null,
          completedAt: prev.completedAt ? new Date(String(prev.completedAt)) : null,
        });
        return { restoredState: this.toTaskDto(restored) };
      }
      throw badRequest(`Cannot undo task action "${entry.action}"`);
    });
  }

  // Tasks
  async createTask(ownerId: string, input: CreateTask, source: ActorSource = 'MANUAL') {
    const created = await this.repo.createTask({
      ownerId,
      title: input.title,
      notes: input.notes ?? null,
      priority: input.priority,
      dueAt: input.dueAt ? new Date(input.dueAt) : null,
    });
    const dto = this.toTaskDto(created);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'CREATE',
      entityType: 'TASK',
      entityId: created.id,
      after: dto,
    });
    return dto;
  }

  async listTasks(
    ownerId: string,
    filter: { status?: TaskRecord['status']; includeArchived?: boolean } = {}
  ) {
    const rows = await this.repo.listTasks(ownerId, filter);
    return rows.map((row) => this.toTaskDto(row));
  }

  async updateTask(ownerId: string, id: string, input: UpdateTask, source: ActorSource = 'MANUAL') {
    const existing = await this.repo.findTaskById(ownerId, id);
    if (!existing) throw notFound('Task not found');

    const nextStatus = input.status ?? existing.status;
    let completedAt = existing.completedAt;
    if (input.status === 'DONE' && !existing.completedAt) {
      completedAt = this.now();
    } else if (input.status === 'OPEN') {
      completedAt = null;
    }

    const updated = await this.repo.updateTask(ownerId, id, {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.status !== undefined ? { status: nextStatus, completedAt } : {}),
      ...(input.dueAt !== undefined ? { dueAt: input.dueAt ? new Date(input.dueAt) : null } : {}),
    });
    const dto = this.toTaskDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'UPDATE',
      entityType: 'TASK',
      entityId: id,
      before: this.toTaskDto(existing),
      after: dto,
    });
    return dto;
  }

  async completeTask(ownerId: string, id: string, source: ActorSource = 'MANUAL') {
    return this.updateTask(ownerId, id, { status: 'DONE' }, source);
  }

  async reopenTask(ownerId: string, id: string, source: ActorSource = 'MANUAL') {
    return this.updateTask(ownerId, id, { status: 'OPEN' }, source);
  }

  async archiveTask(ownerId: string, id: string, source: ActorSource = 'MANUAL') {
    const existing = await this.repo.findTaskById(ownerId, id);
    if (!existing) throw notFound('Task not found');
    const updated = await this.repo.updateTask(ownerId, id, { archivedAt: this.now() });
    const dto = this.toTaskDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'ARCHIVE',
      entityType: 'TASK',
      entityId: id,
      before: this.toTaskDto(existing),
      after: dto,
    });
    return dto;
  }

  // Reminders
  async createReminder(ownerId: string, input: CreateReminder, source: ActorSource = 'MANUAL') {
    const created = await this.repo.createReminder({
      ownerId,
      title: input.title,
      dueAt: new Date(input.dueAt),
      cadence: input.cadence,
      linkedType: input.linkedType ?? null,
      linkedId: input.linkedId ?? null,
    });
    const dto = this.toReminderDto(created);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'CREATE',
      entityType: 'REMINDER',
      entityId: created.id,
      after: dto,
    });
    return dto;
  }

  async listReminders(
    ownerId: string,
    filter: { status?: ReminderRecord['status']; includeArchived?: boolean } = {}
  ) {
    const rows = await this.repo.listReminders(ownerId, filter);
    return rows.map((row) => this.toReminderDto(row));
  }

  async completeReminder(ownerId: string, id: string, source: ActorSource = 'MANUAL') {
    const existing = await this.repo.findReminderById(ownerId, id);
    if (!existing || existing.archivedAt !== null) throw notFound('Reminder not found');

    const now = this.now();
    let updated: ReminderRecord;
    if (existing.cadence !== 'NONE') {
      const currentLocalDate = getLocalDateString(existing.dueAt, this.defaultTimeZone);
      const localDayStart = localMidnightToUtc(currentLocalDate, this.defaultTimeZone);
      const timeOfDayOffsetMs = existing.dueAt.getTime() - localDayStart.getTime();
      const nextLocalDate = computeNextDueDate(currentLocalDate, existing.cadence);
      const nextDueAt = new Date(
        localMidnightToUtc(nextLocalDate, this.defaultTimeZone).getTime() + timeOfDayOffsetMs
      );
      updated = await this.repo.updateReminder(ownerId, id, {
        dueAt: nextDueAt,
        status: 'ACTIVE',
        lastCompletedAt: now,
      });
    } else {
      updated = await this.repo.updateReminder(ownerId, id, {
        status: 'DONE',
        lastCompletedAt: now,
      });
    }

    const dto = this.toReminderDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: existing.cadence !== 'NONE' ? 'ADVANCE' : 'COMPLETE',
      entityType: 'REMINDER',
      entityId: id,
      before: this.toReminderDto(existing),
      after: dto,
    });
    return dto;
  }

  async archiveReminder(ownerId: string, id: string, source: ActorSource = 'MANUAL') {
    const existing = await this.repo.findReminderById(ownerId, id);
    if (!existing) throw notFound('Reminder not found');
    const updated = await this.repo.updateReminder(ownerId, id, { archivedAt: this.now() });
    const dto = this.toReminderDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'ARCHIVE',
      entityType: 'REMINDER',
      entityId: id,
      before: this.toReminderDto(existing),
      after: dto,
    });
    return dto;
  }

  async getUpcoming(ownerId: string, days = 30, includeOverdue = true) {
    const now = this.now();
    const horizon = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

    const [tasks, reminders] = await Promise.all([
      this.repo.listTasks(ownerId, { status: 'OPEN', includeArchived: false }),
      this.repo.listReminders(ownerId, { status: 'ACTIVE', includeArchived: false }),
    ]);

    const items: Array<{
      id: string;
      sourceType: 'TASK' | 'REMINDER';
      title: string;
      dueAt: string;
      overdue: boolean;
      priority?: string;
      cadence?: string;
    }> = [];

    for (const task of tasks) {
      if (!task.dueAt) continue;
      const overdue = task.dueAt < now;
      if (overdue && !includeOverdue) continue;
      if (task.dueAt <= horizon) {
        items.push({
          id: task.id,
          sourceType: 'TASK',
          title: task.title,
          dueAt: task.dueAt.toISOString(),
          overdue,
          priority: task.priority,
        });
      }
    }

    for (const reminder of reminders) {
      const overdue = reminder.dueAt < now;
      if (overdue && !includeOverdue) continue;
      if (reminder.dueAt <= horizon) {
        items.push({
          id: reminder.id,
          sourceType: 'REMINDER',
          title: reminder.title,
          dueAt: reminder.dueAt.toISOString(),
          overdue,
          cadence: reminder.cadence,
        });
      }
    }

    items.sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime());
    return { items, windowDays: days };
  }

  private toTaskDto(row: TaskRecord) {
    return {
      id: row.id,
      title: row.title,
      notes: row.notes,
      priority: row.priority,
      status: row.status,
      dueAt: row.dueAt ? row.dueAt.toISOString() : null,
      completedAt: row.completedAt ? row.completedAt.toISOString() : null,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toReminderDto(row: ReminderRecord) {
    return {
      id: row.id,
      title: row.title,
      dueAt: row.dueAt.toISOString(),
      cadence: row.cadence,
      linkedType: row.linkedType,
      linkedId: row.linkedId,
      status: row.status,
      lastCompletedAt: row.lastCompletedAt ? row.lastCompletedAt.toISOString() : null,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
