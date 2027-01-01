import {
  createApiTokenSchema,
  otpRequestSchema,
  otpVerifySchema,
  refreshSessionSchema,
  totpVerifySchema,
  uuidSchema,
} from '@myverse/contracts';
import { Router } from 'express';
import { z } from 'zod';
import { validateBody, validateParams } from '../middleware/validate.js';
import { createRequireAuth, getPrincipal, requireScope } from './middleware.js';
import type { AuthService } from './service.js';

const idParamSchema = z.object({ id: uuidSchema });

export function createAuthRouter(authService: AuthService): Router {
  const router = Router();
  const requireAuth = createRequireAuth(authService);

  router.post('/otp/request', validateBody(otpRequestSchema), async (req, res) => {
    const result = await authService.requestOtp(req.body.email);
    res.status(200).json(result);
  });

  router.post('/otp/verify', validateBody(otpVerifySchema), async (req, res) => {
    const tokens = await authService.verifyOtp(req.body.email, req.body.code, req.body.deviceLabel);
    res.status(200).json(tokens);
  });

  router.post('/totp/verify', validateBody(totpVerifySchema), async (req, res) => {
    const tokens = await authService.verifyTotpLogin(req.body.code, req.body.deviceLabel);
    res.status(200).json(tokens);
  });

  router.post('/refresh', validateBody(refreshSessionSchema), async (req, res) => {
    const tokens = await authService.refreshSession(req.body.refreshToken);
    res.status(200).json(tokens);
  });

  // Protected owner session & token management
  router.post('/logout', requireAuth, async (_req, res) => {
    const principal = getPrincipal(res);
    if (principal.sessionId) {
      await authService.revokeSession(principal.ownerId, principal.sessionId);
    }
    res.status(200).json({ loggedOut: true });
  });

  router.get('/sessions', requireAuth, requireScope('read'), async (_req, res) => {
    const principal = getPrincipal(res);
    const sessions = await authService.listSessions(principal.ownerId);
    res.status(200).json({ sessions });
  });

  router.delete(
    '/sessions/:id',
    requireAuth,
    requireScope('write'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const principal = getPrincipal(res);
      const { id } = res.locals.validatedParams as { id: string };
      await authService.revokeSession(principal.ownerId, id);
      res.status(200).json({ revoked: true, id });
    }
  );

  router.post('/totp/enroll', requireAuth, requireScope('admin'), async (_req, res) => {
    const principal = getPrincipal(res);
    const enrollment = await authService.enrollTotp(principal.ownerId);
    res.status(200).json(enrollment);
  });

  router.post(
    '/totp/confirm',
    requireAuth,
    requireScope('admin'),
    validateBody(z.object({ code: z.string().regex(/^\d{6}$/) })),
    async (req, res) => {
      const principal = getPrincipal(res);
      const result = await authService.confirmTotpEnrollment(principal.ownerId, req.body.code);
      res.status(200).json(result);
    }
  );

  router.get('/tokens', requireAuth, requireScope('read'), async (_req, res) => {
    const principal = getPrincipal(res);
    const tokens = await authService.listApiTokens(principal.ownerId);
    res.status(200).json({ tokens });
  });

  router.post(
    '/tokens',
    requireAuth,
    requireScope('admin'),
    validateBody(createApiTokenSchema),
    async (req, res) => {
      const principal = getPrincipal(res);
      const created = await authService.createApiToken(principal.ownerId, req.body);
      res.status(201).json(created);
    }
  );

  router.delete(
    '/tokens/:id',
    requireAuth,
    requireScope('admin'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const principal = getPrincipal(res);
      const { id } = res.locals.validatedParams as { id: string };
      await authService.revokeApiToken(principal.ownerId, id);
      res.status(200).json({ revoked: true, id });
    }
  );

  return router;
}
