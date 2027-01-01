import {
  createJournalEntrySchema,
  isoDateSchema,
  listJournalEntriesQuerySchema,
  updateDailySummarySchema,
  updateJournalEntrySchema,
  uuidSchema,
} from '@myverse/contracts';
import { Router } from 'express';
import { z } from 'zod';
import { createRequireAuth, getPrincipal, requireScope } from '../auth/middleware.js';
import type { AuthService } from '../auth/service.js';
import { notFound } from '../errors.js';
import { validateBody, validateParams, validateQuery } from '../middleware/validate.js';
import type { JournalService } from './service.js';

const idParamSchema = z.object({ id: uuidSchema });
const dateParamSchema = z.object({ date: isoDateSchema });
const listSummariesQuerySchema = z.object({
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export function createJournalRouter(
  authService: AuthService,
  journalService: JournalService
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(authService);

  router.use(requireAuth);

  router.get(
    '/entries',
    requireScope('read'),
    validateQuery(listJournalEntriesQuerySchema),
    async (_req, res) => {
      const q = res.locals.validatedQuery as z.infer<typeof listJournalEntriesQuerySchema>;
      const entries = await journalService.listEntries(getPrincipal(res).ownerId, q);
      res.status(200).json({ entries });
    }
  );

  router.post(
    '/entries',
    requireScope('write'),
    validateBody(createJournalEntrySchema),
    async (req, res) => {
      const entry = await journalService.createEntry(getPrincipal(res).ownerId, req.body);
      res.status(201).json({ entry });
    }
  );

  router.patch(
    '/entries/:id',
    requireScope('write'),
    validateParams(idParamSchema),
    validateBody(updateJournalEntrySchema),
    async (req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const entry = await journalService.updateEntry(getPrincipal(res).ownerId, id, req.body);
      res.status(200).json({ entry });
    }
  );

  router.delete(
    '/entries/:id',
    requireScope('write'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const entry = await journalService.archiveEntry(getPrincipal(res).ownerId, id);
      res.status(200).json({ entry });
    }
  );

  router.get(
    '/day/:date',
    requireScope('read'),
    validateParams(dateParamSchema),
    async (_req, res) => {
      const { date } = res.locals.validatedParams as { date: string };
      const day = await journalService.getDayView(getPrincipal(res).ownerId, date);
      res.status(200).json(day);
    }
  );

  router.get(
    '/summaries',
    requireScope('read'),
    validateQuery(listSummariesQuerySchema),
    async (_req, res) => {
      const q = res.locals.validatedQuery as z.infer<typeof listSummariesQuerySchema>;
      const summaries = await journalService.listSummaries(getPrincipal(res).ownerId, q);
      res.status(200).json({ summaries });
    }
  );

  router.get(
    '/summaries/:date',
    requireScope('read'),
    validateParams(dateParamSchema),
    async (_req, res) => {
      const { date } = res.locals.validatedParams as { date: string };
      const summary = await journalService.getDailySummary(getPrincipal(res).ownerId, date);
      if (!summary) throw notFound('Daily summary not found for that date');
      res.status(200).json({ summary });
    }
  );

  router.patch(
    '/summaries/:date',
    requireScope('write'),
    validateParams(dateParamSchema),
    validateBody(updateDailySummarySchema),
    async (req, res) => {
      const { date } = res.locals.validatedParams as { date: string };
      const summary = await journalService.updateSummary(getPrincipal(res).ownerId, date, req.body);
      res.status(200).json({ summary });
    }
  );

  return router;
}
