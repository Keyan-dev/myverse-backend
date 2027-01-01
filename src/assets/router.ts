import {
  createAssetSchema,
  createMaintenanceLogSchema,
  upcomingRenewalsQuerySchema,
  updateAssetSchema,
  upsertInsurancePolicySchema,
  uuidSchema,
} from '@myverse/contracts';
import { Router } from 'express';
import { z } from 'zod';
import { createRequireAuth, getPrincipal, requireScope } from '../auth/middleware.js';
import type { AuthService } from '../auth/service.js';
import { validateBody, validateParams, validateQuery } from '../middleware/validate.js';
import type { AssetsService } from './service.js';

const idParamSchema = z.object({ id: uuidSchema });
const maintenanceBodySchema = createMaintenanceLogSchema.omit({ assetId: true });

export function createAssetsRouters(
  authService: AuthService,
  assetsService: AssetsService
): { assetsRouter: Router; insuranceRouter: Router } {
  const requireAuth = createRequireAuth(authService);

  const assetsRouter = Router();
  assetsRouter.use(requireAuth);

  assetsRouter.get('/', requireScope('read'), async (_req, res) => {
    const assets = await assetsService.listAssets(getPrincipal(res).ownerId);
    res.status(200).json({ assets });
  });

  assetsRouter.post(
    '/',
    requireScope('write'),
    validateBody(createAssetSchema),
    async (req, res) => {
      const asset = await assetsService.createAsset(getPrincipal(res).ownerId, req.body);
      res.status(201).json({ asset });
    }
  );

  assetsRouter.patch(
    '/:id',
    requireScope('write'),
    validateParams(idParamSchema),
    validateBody(updateAssetSchema),
    async (req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const asset = await assetsService.updateAsset(getPrincipal(res).ownerId, id, req.body);
      res.status(200).json({ asset });
    }
  );

  assetsRouter.delete(
    '/:id',
    requireScope('write'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const asset = await assetsService.archiveAsset(getPrincipal(res).ownerId, id);
      res.status(200).json({ asset });
    }
  );

  assetsRouter.get(
    '/:id/maintenance',
    requireScope('read'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const result = await assetsService.listAssetMaintenance(getPrincipal(res).ownerId, id);
      res.status(200).json(result);
    }
  );

  assetsRouter.post(
    '/:id/maintenance',
    requireScope('write'),
    validateParams(idParamSchema),
    validateBody(maintenanceBodySchema),
    async (req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const log = await assetsService.addMaintenanceLog(getPrincipal(res).ownerId, {
        ...req.body,
        assetId: id,
      });
      res.status(201).json({ log });
    }
  );

  const insuranceRouter = Router();
  insuranceRouter.use(requireAuth);

  insuranceRouter.get('/', requireScope('read'), async (_req, res) => {
    const policies = await assetsService.listInsurancePolicies(getPrincipal(res).ownerId);
    res.status(200).json({ policies });
  });

  insuranceRouter.get(
    '/upcoming-renewals',
    requireScope('read'),
    validateQuery(upcomingRenewalsQuerySchema),
    async (_req, res) => {
      const q = res.locals.validatedQuery as z.infer<typeof upcomingRenewalsQuerySchema>;
      const result = await assetsService.getUpcomingRenewals(
        getPrincipal(res).ownerId,
        q.days,
        q.includeOverdue
      );
      res.status(200).json(result);
    }
  );

  insuranceRouter.post(
    '/',
    requireScope('write'),
    validateBody(upsertInsurancePolicySchema),
    async (req, res) => {
      const policy = await assetsService.upsertInsurancePolicy(
        getPrincipal(res).ownerId,
        req.body
      );
      res.status(req.body.id ? 200 : 201).json({ policy });
    }
  );

  insuranceRouter.delete(
    '/:id',
    requireScope('write'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const policy = await assetsService.archiveInsurancePolicy(getPrincipal(res).ownerId, id);
      res.status(200).json({ policy });
    }
  );

  return { assetsRouter, insuranceRouter };
}
