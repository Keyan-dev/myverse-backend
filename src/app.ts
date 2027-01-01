import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { createAiRouters } from './ai/chatRouter.js';
import type { AiOrchestrator } from './ai/orchestrator.js';
import { createAssetsRouters } from './assets/router.js';
import type { AssetsService } from './assets/service.js';
import { createAuthRouter } from './auth/router.js';
import type { AuthService } from './auth/service.js';
import { type AppEnv, loadEnv } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createDashboardRouter } from './dashboard/router.js';
import type { DashboardService } from './dashboard/service.js';
import { createDocumentsRouter } from './documents/router.js';
import type { DocumentsService } from './documents/service.js';
import { createFinanceRouter } from './finance/router.js';
import type { FinanceService } from './finance/service.js';
import { createJournalRouter } from './journal/router.js';
import type { JournalService } from './journal/service.js';
import { createSafetyRouter } from './safety/router.js';
import type { SafetyService } from './safety/service.js';
import { createTasksRouters } from './tasks/router.js';
import type { TasksService } from './tasks/service.js';

export type AppDeps = {
  authService?: AuthService;
  safetyService?: SafetyService;
  financeService?: FinanceService;
  tasksService?: TasksService;
  documentsService?: DocumentsService;
  assetsService?: AssetsService;
  journalService?: JournalService;
  dashboardService?: DashboardService;
  aiOrchestrator?: AiOrchestrator;
};

export function createApp(env: AppEnv = loadEnv(), deps: AppDeps = {}): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(
    cors({
      origin: env.corsOrigins.length > 0 ? env.corsOrigins : env.nodeEnv !== 'production',
      credentials: true,
    })
  );
  app.use(
    rateLimit({
      windowMs: env.rateLimitWindowMs,
      limit: env.rateLimitMaxRequests,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: {
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests, please retry later',
        },
      },
    })
  );
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'myverse-backend',
      timestamp: new Date().toISOString(),
    });
  });

  if (deps.authService) {
    app.use('/api/auth', createAuthRouter(deps.authService));
    if (deps.safetyService) {
      app.use('/api/safety', createSafetyRouter(deps.authService, deps.safetyService));
    }
    if (deps.financeService) {
      app.use('/api/finance', createFinanceRouter(deps.authService, deps.financeService));
    }
    if (deps.tasksService) {
      const { tasksRouter, remindersRouter } = createTasksRouters(
        deps.authService,
        deps.tasksService
      );
      app.use('/api/tasks', tasksRouter);
      app.use('/api/reminders', remindersRouter);
    }
    if (deps.documentsService) {
      app.use('/api/documents', createDocumentsRouter(deps.authService, deps.documentsService));
    }
    if (deps.assetsService) {
      const { assetsRouter, insuranceRouter } = createAssetsRouters(
        deps.authService,
        deps.assetsService
      );
      app.use('/api/assets', assetsRouter);
      app.use('/api/insurance', insuranceRouter);
    }
    if (deps.journalService) {
      app.use('/api/journal', createJournalRouter(deps.authService, deps.journalService));
    }
    if (deps.aiOrchestrator) {
      const { chatRouter, journalSummarizeRouter } = createAiRouters(
        deps.authService,
        deps.aiOrchestrator,
        deps.journalService
      );
      app.use('/api/chat', chatRouter);
      if (journalSummarizeRouter) {
        app.use('/api/journal', journalSummarizeRouter);
      }
    }
    if (deps.dashboardService) {
      app.use('/api', createDashboardRouter(deps.authService, deps.dashboardService));
    }
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
