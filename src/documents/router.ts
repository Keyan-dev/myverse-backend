import {
  confirmDocumentUploadSchema,
  prepareDocumentUploadSchema,
  searchDocumentsQuerySchema,
  updateDocumentSchema,
  uuidSchema,
} from '@myverse/contracts';
import { Router } from 'express';
import { z } from 'zod';
import { createRequireAuth, getPrincipal, requireScope } from '../auth/middleware.js';
import type { AuthService } from '../auth/service.js';
import { validateBody, validateParams, validateQuery } from '../middleware/validate.js';
import type { DocumentsService } from './service.js';

const idParamSchema = z.object({ id: uuidSchema });

export function createDocumentsRouter(
  authService: AuthService,
  documentsService: DocumentsService
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(authService);

  router.use(requireAuth);

  router.get(
    '/',
    requireScope('read'),
    validateQuery(searchDocumentsQuerySchema),
    async (_req, res) => {
      const q = res.locals.validatedQuery as z.infer<typeof searchDocumentsQuerySchema>;
      const documents = await documentsService.searchDocuments(getPrincipal(res).ownerId, q);
      res.status(200).json({ documents });
    }
  );

  router.post(
    '/prepare-upload',
    requireScope('write'),
    validateBody(prepareDocumentUploadSchema),
    async (req, res) => {
      const result = await documentsService.prepareUpload(getPrincipal(res).ownerId, req.body);
      res.status(201).json(result);
    }
  );

  router.post(
    '/confirm-upload',
    requireScope('write'),
    validateBody(confirmDocumentUploadSchema),
    async (req, res) => {
      const document = await documentsService.confirmUpload(
        getPrincipal(res).ownerId,
        req.body.documentId
      );
      res.status(200).json({ document });
    }
  );

  router.get(
    '/:id/download-url',
    requireScope('read'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const result = await documentsService.getDownloadUrl(getPrincipal(res).ownerId, id);
      res.status(200).json(result);
    }
  );

  router.patch(
    '/:id',
    requireScope('write'),
    validateParams(idParamSchema),
    validateBody(updateDocumentSchema),
    async (req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const document = await documentsService.updateDocument(
        getPrincipal(res).ownerId,
        id,
        req.body
      );
      res.status(200).json({ document });
    }
  );

  router.delete(
    '/:id',
    requireScope('write'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const document = await documentsService.archiveDocument(getPrincipal(res).ownerId, id);
      res.status(200).json({ document });
    }
  );

  return router;
}
