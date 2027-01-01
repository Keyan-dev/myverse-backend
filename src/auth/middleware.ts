import type { TokenScope } from '@myverse/contracts';
import type { NextFunction, Request, Response } from 'express';
import { forbidden } from '../errors.js';
import type { AuthenticatedPrincipal, AuthService } from './service.js';

export function getPrincipal(res: Response): AuthenticatedPrincipal {
  return res.locals.principal as AuthenticatedPrincipal;
}

export function createRequireAuth(authService: AuthService) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.locals.principal = await authService.authenticateBearer(req.headers.authorization);
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireScope(scope: TokenScope) {
  return (_req: Request, res: Response, next: NextFunction) => {
    const principal = getPrincipal(res);
    if (!principal) {
      return next(forbidden('Missing authenticated principal'));
    }
    if (principal.scopes.includes('admin') || principal.scopes.includes(scope)) {
      return next();
    }
    return next(forbidden(`Missing required scope: ${scope}`));
  };
}
