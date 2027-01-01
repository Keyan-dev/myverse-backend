import {
  createAccountSchema,
  createCategorySchema,
  createDebtSchema,
  createRecurringRuleSchema,
  createTransactionSchema,
  isoDateSchema,
  listTransactionsQuerySchema,
  recordDebtPaymentSchema,
  updateTransactionSchema,
  uuidSchema,
} from '@myverse/contracts';
import { Router } from 'express';
import { z } from 'zod';
import { createRequireAuth, getPrincipal, requireScope } from '../auth/middleware.js';
import type { AuthService } from '../auth/service.js';
import { validateBody, validateParams, validateQuery } from '../middleware/validate.js';
import type { FinanceService } from './service.js';

const idParamSchema = z.object({ id: uuidSchema });
const dailyQuerySchema = z.object({ date: isoDateSchema.optional() });
const monthQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/, 'Expected YYYY-MM').optional(),
});
const categoryListQuerySchema = z.object({
  kind: z.enum(['INCOME', 'EXPENSE']).optional(),
});

export function createFinanceRouter(
  authService: AuthService,
  financeService: FinanceService
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(authService);

  router.use(requireAuth);

  // Accounts
  router.get('/accounts', requireScope('read'), async (_req, res) => {
    const accounts = await financeService.listAccounts(getPrincipal(res).ownerId);
    res.status(200).json({ accounts });
  });

  router.post(
    '/accounts',
    requireScope('write'),
    validateBody(createAccountSchema),
    async (req, res) => {
      const account = await financeService.createAccount(getPrincipal(res).ownerId, req.body);
      res.status(201).json({ account });
    }
  );

  router.delete(
    '/accounts/:id',
    requireScope('write'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const account = await financeService.archiveAccount(getPrincipal(res).ownerId, id);
      res.status(200).json({ account });
    }
  );

  // Categories
  router.get(
    '/categories',
    requireScope('read'),
    validateQuery(categoryListQuerySchema),
    async (_req, res) => {
      const { kind } = res.locals.validatedQuery as { kind?: 'INCOME' | 'EXPENSE' };
      const categories = await financeService.listCategories(getPrincipal(res).ownerId, kind);
      res.status(200).json({ categories });
    }
  );

  router.post(
    '/categories',
    requireScope('write'),
    validateBody(createCategorySchema),
    async (req, res) => {
      const category = await financeService.createCategory(getPrincipal(res).ownerId, req.body);
      res.status(201).json({ category });
    }
  );

  // Transactions
  router.get(
    '/transactions',
    requireScope('read'),
    validateQuery(listTransactionsQuerySchema),
    async (_req, res) => {
      const query = res.locals.validatedQuery as z.infer<typeof listTransactionsQuerySchema>;
      const result = await financeService.listTransactions(getPrincipal(res).ownerId, query);
      res.status(200).json(result);
    }
  );

  router.post(
    '/transactions',
    requireScope('write'),
    validateBody(createTransactionSchema),
    async (req, res) => {
      const transaction = await financeService.createTransaction(
        getPrincipal(res).ownerId,
        req.body
      );
      res.status(201).json({ transaction });
    }
  );

  router.patch(
    '/transactions/:id',
    requireScope('write'),
    validateParams(idParamSchema),
    validateBody(updateTransactionSchema),
    async (req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const transaction = await financeService.updateTransaction(
        getPrincipal(res).ownerId,
        id,
        req.body
      );
      res.status(200).json({ transaction });
    }
  );

  router.delete(
    '/transactions/:id',
    requireScope('write'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const transaction = await financeService.archiveTransaction(getPrincipal(res).ownerId, id);
      res.status(200).json({ transaction });
    }
  );

  // Rollups & summaries
  router.get(
    '/daily-summary',
    requireScope('read'),
    validateQuery(dailyQuerySchema),
    async (_req, res) => {
      const { date } = res.locals.validatedQuery as { date?: string };
      const summary = await financeService.getDailySummary(getPrincipal(res).ownerId, date);
      res.status(200).json(summary);
    }
  );

  router.get(
    '/summary',
    requireScope('read'),
    validateQuery(monthQuerySchema),
    async (_req, res) => {
      const { month } = res.locals.validatedQuery as { month?: string };
      const summary = await financeService.getMonthSummary(getPrincipal(res).ownerId, month);
      res.status(200).json(summary);
    }
  );

  // Debts
  router.get('/debts', requireScope('read'), async (_req, res) => {
    const result = await financeService.listDebts(getPrincipal(res).ownerId);
    res.status(200).json(result);
  });

  router.post(
    '/debts',
    requireScope('write'),
    validateBody(createDebtSchema),
    async (req, res) => {
      const debt = await financeService.createDebt(getPrincipal(res).ownerId, req.body);
      res.status(201).json({ debt });
    }
  );

  router.post(
    '/debts/pay',
    requireScope('write'),
    validateBody(recordDebtPaymentSchema),
    async (req, res) => {
      const result = await financeService.recordDebtPayment(getPrincipal(res).ownerId, req.body);
      res.status(200).json(result);
    }
  );

  // Recurring rules
  router.get('/recurring', requireScope('read'), async (_req, res) => {
    const rules = await financeService.listRecurringRules(getPrincipal(res).ownerId);
    res.status(200).json({ rules });
  });

  router.post(
    '/recurring',
    requireScope('write'),
    validateBody(createRecurringRuleSchema),
    async (req, res) => {
      const rule = await financeService.createRecurringRule(getPrincipal(res).ownerId, req.body);
      res.status(201).json({ rule });
    }
  );

  router.post(
    '/recurring/:id/advance',
    requireScope('write'),
    validateParams(idParamSchema),
    async (_req, res) => {
      const { id } = res.locals.validatedParams as { id: string };
      const rule = await financeService.advanceRecurringRule(getPrincipal(res).ownerId, id);
      res.status(200).json({ rule });
    }
  );

  return router;
}
