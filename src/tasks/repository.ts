import type { EntityType } from '@myverse/contracts';
import type { PrismaClient } from '@prisma/client';

export type TaskRecord = {
  id: string;
  ownerId: string;
  title: string;
  notes: string | null;
  priority: 'LOW' | 'MEDIUM' | 'HIGH';
  status: 'OPEN' | 'DONE';
  dueAt: Date | null;
  completedAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type ReminderRecord = {
  id: string;
  ownerId: string;
  title: string;
  dueAt: Date;
  cadence: 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  linkedType: EntityType | null;
  linkedId: string | null;
  status: 'ACTIVE' | 'DONE';
  lastCompletedAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export interface TasksRepository {
  createTask(data: {
    ownerId: string;
    title: string;
    notes?: string | null;
    priority: TaskRecord['priority'];
    dueAt?: Date | null;
  }): Promise<TaskRecord>;
  findTaskById(ownerId: string, id: string): Promise<TaskRecord | null>;
  updateTask(
    ownerId: string,
    id: string,
    data: Partial<{
      title: string;
      notes: string | null;
      priority: TaskRecord['priority'];
      status: TaskRecord['status'];
      dueAt: Date | null;
      completedAt: Date | null;
      archivedAt: Date | null;
    }>
  ): Promise<TaskRecord>;
  listTasks(
    ownerId: string,
    filter?: { status?: TaskRecord['status']; includeArchived?: boolean }
  ): Promise<TaskRecord[]>;

  createReminder(data: {
    ownerId: string;
    title: string;
    dueAt: Date;
    cadence: ReminderRecord['cadence'];
    linkedType?: EntityType | null;
    linkedId?: string | null;
  }): Promise<ReminderRecord>;
  findReminderById(ownerId: string, id: string): Promise<ReminderRecord | null>;
  updateReminder(
    ownerId: string,
    id: string,
    data: Partial<{
      dueAt: Date;
      status: ReminderRecord['status'];
      lastCompletedAt: Date | null;
      archivedAt: Date | null;
    }>
  ): Promise<ReminderRecord>;
  listReminders(
    ownerId: string,
    filter?: { status?: ReminderRecord['status']; includeArchived?: boolean }
  ): Promise<ReminderRecord[]>;
}

export function createPrismaTasksRepository(prisma: PrismaClient): TasksRepository {
  return {
    createTask: (data) =>
      prisma.task.create({
        data: {
          ownerId: data.ownerId,
          title: data.title,
          notes: data.notes ?? null,
          priority: data.priority,
          dueAt: data.dueAt ?? null,
        },
      }),
    findTaskById: (ownerId, id) => prisma.task.findFirst({ where: { id, ownerId } }),
    updateTask: (_ownerId, id, data) => prisma.task.update({ where: { id }, data }),
    listTasks: (ownerId, filter = {}) =>
      prisma.task.findMany({
        where: {
          ownerId,
          ...(filter.includeArchived ? {} : { archivedAt: null }),
          ...(filter.status ? { status: filter.status } : {}),
        },
        orderBy: [{ dueAt: 'asc' }, { createdAt: 'desc' }],
      }),

    createReminder: (data) =>
      prisma.reminder.create({
        data: {
          ownerId: data.ownerId,
          title: data.title,
          dueAt: data.dueAt,
          cadence: data.cadence,
          linkedType: data.linkedType ?? null,
          linkedId: data.linkedId ?? null,
        },
      }),
    findReminderById: (ownerId, id) =>
      prisma.reminder.findFirst({ where: { id, ownerId } }) as Promise<ReminderRecord | null>,
    updateReminder: (_ownerId, id, data) =>
      prisma.reminder.update({ where: { id }, data }) as Promise<ReminderRecord>,
    listReminders: (ownerId, filter = {}) =>
      prisma.reminder.findMany({
        where: {
          ownerId,
          ...(filter.includeArchived ? {} : { archivedAt: null }),
          ...(filter.status ? { status: filter.status } : {}),
        },
        orderBy: { dueAt: 'asc' },
      }) as Promise<ReminderRecord[]>,
  };
}
