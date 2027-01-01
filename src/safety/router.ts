import { paginationSchema, pendingActionStatusSchema, uuidSchema } from '@myverse/contracts';
import { Router } from 'express';
import { z } from 'zod';
import { createRequireAuth, getPrincipal, requireScope } from '../auth/middleware.js';
import type { AuthService } from '../auth/service.js';
import { validateParams, validateQuery } from '../middleware/validate.js';
import type { SafetyService } from './service.js';

const idParamSchema = z.object({ id: uuidSchema });
const listPendingQuerySchema = z.object({
  status: pendingActionStatusSchema.optional(),
});

export function createSafetyRouter(authService: AuthService, safetyService: SafetyService): Router {
  const router = Router();
  const requireAuth = createRequireAuth(authService);

  router.use(requireAuth);

  router.get(
    '/pending',
    requireScope('read'),
    validateQuery(listPendingQuerySchema),
    async (_req, res) => {
      const principal = getPrincipal(res);
      const { status } = res.locals.validatedQuery as {
        status?: 'PENDING' | 'EXECUTED' | 'CANCELLED' | 'EXPIRED';
      };
      const actions = await safetyService.listPendingActions(principal.ownerId, status);
      res.status(200).json({ actions });
    }
  );

  router.post(
    '/pending/:id/confirm',
    requireScope('confirm'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const principal = getPrincipal(res);
      const { id } = res.locals.validatedParams as { id: string };
      const outcome = await safetyService.confirmAction(principal.ownerId, id);
      res.status(200).json(outcome);
    }
  );

  router.post(
    '/pending/:id/cancel',
    requireScope('confirm'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const principal = getPrincipal(res);
      const { id } = res.locals.validatedParams as { id: string };
      const action = await safetyService.cancelAction(principal.ownerId, id);
      res.status(200).json({ action });
    }
  );

  router.get(
    '/activity',
    requireScope('read'),
    validateQuery(paginationSchema),
    async (_req, res) => {
      const principal = getPrincipal(res);
      const { limit, offset } = res.locals.validatedQuery as { limit: number; offset: number };
      const entries = await safetyService.listActivity(principal.ownerId, limit, offset);
      res.status(200).json({ entries });
    }
  );

  router.post(
    '/activity/:id/undo',
    requireScope('confirm'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const principal = getPrincipal(res);
      const { id } = res.locals.validatedParams as { id: string };
      const result = await safetyService.undoActivity(principal.ownerId, id);
      res.status(200).json(result);
    }
  );

  return router;
}
