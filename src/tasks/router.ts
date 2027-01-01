import {
  createReminderSchema,
  createTaskSchema,
  reminderStatusSchema,
  taskStatusSchema,
  upcomingWindowQuerySchema,
  updateTaskSchema,
  uuidSchema,
} from '@myverse/contracts';
import { Router } from 'express';
import { z } from 'zod';
import { createRequireAuth, getPrincipal, requireScope } from '../auth/middleware.js';
import type { AuthService } from '../auth/service.js';
import { validateBody, validateParams, validateQuery } from '../middleware/validate.js';
import type { TasksService } from './service.js';

const idParamSchema = z.object({ id: uuidSchema });
const listTasksQuerySchema = z.object({
  status: taskStatusSchema.optional(),
  includeArchived: z.coerce.boolean().default(false),
});
const listRemindersQuerySchema = z.object({
  status: reminderStatusSchema.optional(),
  includeArchived: z.coerce.boolean().default(false),
});

export function createTasksRouters(
  authService: AuthService,
  tasksService: TasksService
): { tasksRouter: Router; remindersRouter: Router } {
  const requireAuth = createRequireAuth(authService);

  const tasksRouter = Router();
  tasksRouter.use(requireAuth);

  tasksRouter.get(
    '/',
    requireScope('read'),
    validateQuery(listTasksQuerySchema),
    async (_req, res) => {
      const q = res.locals.validatedQuery as z.infer<typeof listTasksQuerySchema>;
      const tasks = await tasksService.listTasks(getPrincipal(res).ownerId, q);
      res.status(200).json({ tasks });
    }
  );

  tasksRouter.get(
    '/upcoming',
    requireScope('read'),
    validateQuery(upcomingWindowQuerySchema),
    async (_req, res) => {
      const q = res.locals.validatedQuery as z.infer<typeof upcomingWindowQuerySchema>;
      const result = await tasksService.getUpcoming(
        getPrincipal(res).ownerId,
        q.days,
        q.includeOverdue
      );
      res.status(200).json(result);
    }
  );

  tasksRouter.post(
    '/',
    requireScope('write'),
    validateBody(createTaskSchema),
    async (req, res) => {
      const task = await tasksService.createTask(getPrincipal(res).ownerId, req.body);
      res.status(201).json({ task });
    }
  );

  tasksRouter.patch(
    '/:id',
    requireScope('write'),
    validateParams(idParamSchema),
    validateBody(updateTaskSchema),
    async (req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const task = await tasksService.updateTask(getPrincipal(res).ownerId, id, req.body);
      res.status(200).json({ task });
    }
  );

  tasksRouter.post(
    '/:id/complete',
    requireScope('write'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const task = await tasksService.completeTask(getPrincipal(res).ownerId, id);
      res.status(200).json({ task });
    }
  );

  tasksRouter.post(
    '/:id/reopen',
    requireScope('write'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const task = await tasksService.reopenTask(getPrincipal(res).ownerId, id);
      res.status(200).json({ task });
    }
  );

  tasksRouter.delete(
    '/:id',
    requireScope('write'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const task = await tasksService.archiveTask(getPrincipal(res).ownerId, id);
      res.status(200).json({ task });
    }
  );

  const remindersRouter = Router();
  remindersRouter.use(requireAuth);

  remindersRouter.get(
    '/',
    requireScope('read'),
    validateQuery(listRemindersQuerySchema),
    async (_req, res) => {
      const q = res.locals.validatedQuery as z.infer<typeof listRemindersQuerySchema>;
      const reminders = await tasksService.listReminders(getPrincipal(res).ownerId, q);
      res.status(200).json({ reminders });
    }
  );

  remindersRouter.get(
    '/upcoming',
    requireScope('read'),
    validateQuery(upcomingWindowQuerySchema),
    async (_req, res) => {
      const q = res.locals.validatedQuery as z.infer<typeof upcomingWindowQuerySchema>;
      const result = await tasksService.getUpcoming(
        getPrincipal(res).ownerId,
        q.days,
        q.includeOverdue
      );
      res.status(200).json(result);
    }
  );

  remindersRouter.post(
    '/',
    requireScope('write'),
    validateBody(createReminderSchema),
    async (req, res) => {
      const reminder = await tasksService.createReminder(getPrincipal(res).ownerId, req.body);
      res.status(201).json({ reminder });
    }
  );

  remindersRouter.post(
    '/:id/complete',
    requireScope('write'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const reminder = await tasksService.completeReminder(getPrincipal(res).ownerId, id);
      res.status(200).json({ reminder });
    }
  );

  remindersRouter.delete(
    '/:id',
    requireScope('write'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const reminder = await tasksService.archiveReminder(getPrincipal(res).ownerId, id);
      res.status(200).json({ reminder });
    }
  );

  return { tasksRouter, remindersRouter };
}
