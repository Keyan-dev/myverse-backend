import { crossDomainSearchQuerySchema, exportQuerySchema } from '@myverse/contracts';
import { Router } from 'express';
import type { z } from 'zod';
import { createRequireAuth, getPrincipal, requireScope } from '../auth/middleware.js';
import type { AuthService } from '../auth/service.js';
import { validateQuery } from '../middleware/validate.js';
import type { DashboardService } from './service.js';

export function createDashboardRouter(
  authService: AuthService,
  dashboardService: DashboardService
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(authService);

  router.use(requireAuth);

  router.get('/dashboard', requireScope('read'), async (_req, res) => {
    const summary = await dashboardService.getDashboardSummary(getPrincipal(res).ownerId);
    res.status(200).json(summary);
  });

  router.get(
    '/search',
    requireScope('read'),
    validateQuery(crossDomainSearchQuerySchema),
    async (_req, res) => {
      const q = res.locals.validatedQuery as z.infer<typeof crossDomainSearchQuerySchema>;
      const result = await dashboardService.searchAll(getPrincipal(res).ownerId, q);
      res.status(200).json(result);
    }
  );

  router.get(
    '/export',
    requireScope('read'),
    validateQuery(exportQuerySchema),
    async (_req, res) => {
      const q = res.locals.validatedQuery as z.infer<typeof exportQuerySchema>;
      const exported = await dashboardService.exportData(getPrincipal(res).ownerId, q);
      res.setHeader('Content-Type', exported.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
      res.status(200).send(exported.body);
    }
  );

  return router;
}
