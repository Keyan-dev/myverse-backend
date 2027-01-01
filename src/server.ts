import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { AiOrchestrator } from './ai/orchestrator.js';
import { createAxProvider } from './ai/provider.js';
import { buildMyVerseTools } from './ai/tools.js';
import { AiBudgetGuard, createPrismaAiUsageRepository } from './ai/usage.js';
import { createApp } from './app.js';
import { createPrismaAssetsRepository } from './assets/repository.js';
import { AssetsService } from './assets/service.js';
import { createResendEmailSender, type EmailSender } from './auth/email.js';
import { createPrismaAuthRepository } from './auth/repository.js';
import { AuthService } from './auth/service.js';
import { loadEnv } from './config/env.js';
import { DashboardService } from './dashboard/service.js';
import { createPrismaDocumentsRepository } from './documents/repository.js';
import { createSigV4S3Presigner, type S3Presigner } from './documents/s3.js';
import { DocumentsService } from './documents/service.js';
import { createPrismaFinanceRepository } from './finance/repository.js';
import { FinanceService } from './finance/service.js';
import { createPrismaJournalRepository } from './journal/repository.js';
import { JournalService } from './journal/service.js';
import { createPrismaSafetyRepository } from './safety/repository.js';
import { SafetyService } from './safety/service.js';
import { createPrismaTasksRepository } from './tasks/repository.js';
import { TasksService } from './tasks/service.js';

/**
 * Loads .env.local / .env from cwd or monorepo root without overriding explicit env vars.
 */
function loadLocalEnvFiles(): void {
  const candidates = [
    resolve(process.cwd(), '.env.local'),
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), '..', '..', '.env.local'),
    resolve(process.cwd(), '..', '..', '.env'),
  ];
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    const raw = readFileSync(file, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  }
}

function isPlaceholder(value: string | undefined): boolean {
  return !value || /replace-with|example\.com/i.test(value);
}

function createEmailSenderFromEnv(): EmailSender {
  const apiKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.RESEND_FROM_EMAIL;
  if (!isPlaceholder(apiKey) && !isPlaceholder(fromEmail)) {
    return createResendEmailSender(apiKey!, fromEmail!);
  }
  return {
    async sendOtp() {
      throw new Error('RESEND_API_KEY and RESEND_FROM_EMAIL must be configured in .env.local');
    },
  };
}

function createS3PresignerFromEnv(): S3Presigner {
  const region = process.env.AWS_REGION || 'ap-south-1';
  const bucket = process.env.S3_VAULT_BUCKET;
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;

  if (!isPlaceholder(bucket) && !isPlaceholder(accessKeyId) && !isPlaceholder(secretAccessKey)) {
    return createSigV4S3Presigner({
      region,
      bucket: bucket!,
      accessKeyId: accessKeyId!,
      secretAccessKey: secretAccessKey!,
    });
  }

  return {
    async presignPutObject() {
      throw new Error('S3 vault credentials are not configured yet in .env.local');
    },
    async presignGetObject() {
      throw new Error('S3 vault credentials are not configured yet in .env.local');
    },
  };
}

function requireSecret(name: string): string {
  const val = process.env[name];
  if (!val || isPlaceholder(val)) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return val;
}

loadLocalEnvFiles();
const env = loadEnv();
const prisma = new PrismaClient();

const defaultCurrency = (process.env.DEFAULT_CURRENCY || 'INR').toUpperCase();
const defaultTimeZone = process.env.DEFAULT_TIMEZONE || 'Asia/Kolkata';
const confirmThresholdMinor = process.env.CONFIRM_THRESHOLD_MINOR
  ? BigInt(process.env.CONFIRM_THRESHOLD_MINOR)
  : 1_000_000n;

const authService = new AuthService(
  createPrismaAuthRepository(prisma),
  createEmailSenderFromEnv(),
  {
    ownerEmail: requireSecret('OWNER_EMAIL'),
    jwtAccessSecret: requireSecret('JWT_ACCESS_SECRET'),
    jwtRefreshSecret: requireSecret('JWT_REFRESH_SECRET'),
    otpHashSecret: requireSecret('OTP_HASH_SECRET'),
    totpEncryptionKey: requireSecret('TOTP_ENCRYPTION_KEY'),
  }
);

const safetyService = new SafetyService(createPrismaSafetyRepository(prisma), {
  confirmThresholdMinor,
});
const financeService = new FinanceService(createPrismaFinanceRepository(prisma), safetyService, {
  defaultCurrency,
  defaultTimeZone,
});
const tasksService = new TasksService(createPrismaTasksRepository(prisma), safetyService, {
  defaultTimeZone,
});
const documentsService = new DocumentsService(
  createPrismaDocumentsRepository(prisma),
  createS3PresignerFromEnv(),
  safetyService
);
const assetsService = new AssetsService(createPrismaAssetsRepository(prisma), safetyService, {
  defaultCurrency,
  defaultTimeZone,
});
const journalService = new JournalService(createPrismaJournalRepository(prisma), safetyService, {
  financeService,
  tasksService,
  defaultCurrency,
  defaultTimeZone,
});
const dashboardService = new DashboardService({
  financeService,
  tasksService,
  documentsService,
  assetsService,
  journalService,
  safetyService,
  defaultCurrency,
  defaultTimeZone,
});

// Wire AI Orchestrator only when provider credentials are valid so core APIs always boot cleanly.
let aiOrchestrator: AiOrchestrator | undefined;
const llmProviderName = (process.env.LLM_PROVIDER || 'groq') as
  | 'groq'
  | 'openai-compatible'
  | 'local-ollama';
const llmKey = process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY;
if (llmProviderName === 'local-ollama' || !isPlaceholder(llmKey)) {
  const provider = createAxProvider({
    provider: llmProviderName,
    apiKey: llmKey,
    apiUrl: process.env.LLM_API_URL,
    modelFast: process.env.GROQ_MODEL_FAST,
    modelStrong: process.env.GROQ_MODEL_STRONG,
  });
  const budgetGuard = new AiBudgetGuard(createPrismaAiUsageRepository(prisma), {
    dailyRequestLimit: Number(process.env.AI_DAILY_REQUEST_LIMIT || 100),
    dailyTokenLimit: Number(process.env.AI_DAILY_TOKEN_LIMIT || 100_000),
    defaultTimeZone,
  });
  const tools = buildMyVerseTools({
    financeService,
    tasksService,
    documentsService,
    assetsService,
    journalService,
    dashboardService,
    safetyService,
    source: 'AI_AGENT',
    defaultTimeZone,
    getOrchestrator: () => aiOrchestrator,
  });
  aiOrchestrator = new AiOrchestrator(provider, budgetGuard, tools);
}

const app = createApp(env, {
  authService,
  safetyService,
  financeService,
  tasksService,
  documentsService,
  assetsService,
  journalService,
  dashboardService,
  aiOrchestrator,
});

const server = app.listen(env.port, () => {
  console.log(
    `myverse-backend listening on port ${env.port} (${env.nodeEnv}) [ai=${aiOrchestrator ? llmProviderName : 'disabled'}]`
  );
});

function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down gracefully...`);
  server.close(async () => {
    await prisma.$disconnect().catch(() => {});
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
