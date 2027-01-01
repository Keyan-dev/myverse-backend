import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../dist/app.js';
import { AssetsService } from '../dist/assets/service.js';
import { AuthService } from '../dist/auth/service.js';
import { escapeCsvCell } from '../dist/dashboard/csv.js';
import { DashboardService } from '../dist/dashboard/service.js';
import { DocumentsService } from '../dist/documents/service.js';
import { FinanceService } from '../dist/finance/service.js';
import { JournalService } from '../dist/journal/service.js';
import { SafetyService } from '../dist/safety/service.js';
import { TasksService } from '../dist/tasks/service.js';
import { prismaDateToDateString } from '../dist/utils/dates.js';

function createFullHarness() {
  // 2027-01-01 09:00 IST
  const currentNow = new Date('2027-01-01T03:30:00.000Z');
  const ownerId = randomUUID();
  const transactions = [];
  const categories = [];
  const debts = [];
  const tasks = [];
  const reminders = [];
  const docs = [];
  const assets = [];
  const policies = [];
  const journalEntries = [];
  const summaries = [];
  const logs = [];

  const safetyService = new SafetyService(
    {
      createPendingAction: async () => { throw new Error('unused'); },
      findPendingActionById: async () => null,
      listPendingActions: async () => [],
      updatePendingActionStatus: async () => false,
      expireOverduePendingActions: async () => 0,
      createActivityLog: async (d) => {
        const rec = { id: randomUUID(), ...d, revertedByLogId: null, createdAt: currentNow };
        logs.unshift(rec);
        return rec;
      },
      findActivityLogById: async () => null,
      listActivityLogs: async (_o, limit = 25) => logs.slice(0, limit),
      markActivityReverted: async () => false,
    },
    { now: () => currentNow }
  );

  const financeService = new FinanceService(
    {
      createAccount: async () => { throw new Error('unused'); },
      listAccounts: async () => [],
      findAccountById: async () => null,
      archiveAccount: async () => null,
      createCategory: async (d) => {
        const c = { id: randomUUID(), ...d, color: null, archivedAt: null, createdAt: currentNow, updatedAt: currentNow };
        categories.push(c);
        return c;
      },
      listCategories: async () => categories,
      findCategoryByName: async (_o, name, kind) =>
        categories.find((c) => c.name.toLowerCase() === name.toLowerCase() && c.kind === kind) ?? null,
      createTransaction: async (d) => {
        const t = { id: randomUUID(), accountId: null, categoryId: null, note: null, debtId: null, recurringRuleId: null, ...d, archivedAt: null, createdAt: currentNow, updatedAt: currentNow };
        transactions.push(t);
        return t;
      },
      findTransactionById: async () => null,
      updateTransaction: async () => { throw new Error('unused'); },
      listTransactions: async (f) =>
        transactions.filter((t) => {
          if (t.ownerId !== f.ownerId || (!f.includeArchived && t.archivedAt)) return false;
          if (f.fromUtc && t.occurredAt < f.fromUtc) return false;
          if (f.toUtcExclusive && t.occurredAt >= f.toUtcExclusive) return false;
          return true;
        }),
      createDebt: async (d) => {
        const r = { id: randomUUID(), lender: null, interestRateBps: null, dueDate: null, note: null, ...d, status: 'ACTIVE', archivedAt: null, createdAt: currentNow, updatedAt: currentNow };
        debts.push(r);
        return r;
      },
      findDebtById: async () => null,
      listDebts: async () => debts,
      recordDebtPaymentAtomic: async () => { throw new Error('unused'); },
      createRecurringRule: async () => { throw new Error('unused'); },
      findRecurringRuleById: async () => null,
      listRecurringRules: async () => [],
      updateRecurringNextDueDate: async () => { throw new Error('unused'); },
    },
    safetyService,
    { defaultCurrency: 'INR', defaultTimeZone: 'Asia/Kolkata', now: () => currentNow }
  );

  const tasksService = new TasksService(
    {
      createTask: async (d) => {
        const t = { id: randomUUID(), notes: null, dueAt: null, ...d, status: 'OPEN', completedAt: null, archivedAt: null, createdAt: currentNow, updatedAt: currentNow };
        tasks.push(t);
        return t;
      },
      findTaskById: async () => null,
      updateTask: async () => { throw new Error('unused'); },
      listTasks: async (_o, f = {}) => tasks.filter((t) => (!f.status || t.status === f.status) && !t.archivedAt),
      createReminder: async (d) => {
        const r = { id: randomUUID(), linkedType: null, linkedId: null, ...d, status: 'ACTIVE', lastCompletedAt: null, archivedAt: null, createdAt: currentNow, updatedAt: currentNow };
        reminders.push(r);
        return r;
      },
      findReminderById: async () => null,
      updateReminder: async () => { throw new Error('unused'); },
      listReminders: async () => reminders,
    },
    safetyService,
    { defaultTimeZone: 'Asia/Kolkata', now: () => currentNow }
  );

  const documentsService = new DocumentsService(
    {
      createDocument: async (d) => {
        const r = { ...d, status: 'ACTIVE', linkedType: null, linkedId: null, archivedAt: null, createdAt: currentNow, updatedAt: currentNow };
        docs.push(r);
        return r;
      },
      findDocumentById: async () => null,
      updateDocument: async () => { throw new Error('unused'); },
      searchDocuments: async (f) => {
        const term = f.q?.trim().toLowerCase();
        return docs.filter((d) => !term || d.title.toLowerCase().includes(term) || d.tags.some((t) => t.includes(term)));
      },
    },
    {
      presignPutObject: async () => ({ url: 'https://example.invalid/put', expiresInSeconds: 300 }),
      presignGetObject: async () => ({ url: 'https://example.invalid/get', expiresInSeconds: 300 }),
    },
    safetyService,
    { now: () => currentNow }
  );

  const assetsService = new AssetsService(
    {
      createAsset: async (d) => {
        const r = { id: randomUUID(), purchaseDate: null, purchaseCostMinor: null, identifier: null, metadata: null, ...d, archivedAt: null, createdAt: currentNow, updatedAt: currentNow };
        assets.push(r);
        return r;
      },
      findAssetById: async (oId, id) => assets.find((a) => a.ownerId === oId && a.id === id) ?? null,
      updateAsset: async () => { throw new Error('unused'); },
      listAssets: async () => assets,
      createMaintenanceLog: async () => { throw new Error('unused'); },
      listMaintenanceLogs: async () => [],
      createInsurancePolicy: async (d) => {
        const r = { id: randomUUID(), policyNumber: null, coverageMinor: null, premiumMinor: null, startDate: null, assetId: null, metadata: null, ...d, archivedAt: null, createdAt: currentNow, updatedAt: currentNow };
        policies.push(r);
        return r;
      },
      findInsurancePolicyById: async () => null,
      updateInsurancePolicy: async () => { throw new Error('unused'); },
      listInsurancePolicies: async () => policies,
    },
    safetyService,
    { defaultCurrency: 'INR', defaultTimeZone: 'Asia/Kolkata', now: () => currentNow }
  );

  const journalService = new JournalService(
    {
      createEntry: async (d) => {
        const r = { id: randomUUID(), title: null, mood: null, linkedType: null, linkedId: null, ...d, archivedAt: null, createdAt: currentNow, updatedAt: currentNow };
        journalEntries.push(r);
        return r;
      },
      findEntryById: async () => null,
      updateEntry: async () => { throw new Error('unused'); },
      listEntries: async (f) => {
        const term = f.q?.trim().toLowerCase();
        return journalEntries.filter((e) => {
          const dStr = prismaDateToDateString(e.entryDate);
          if (f.fromDate && dStr < prismaDateToDateString(f.fromDate)) return false;
          if (f.toDate && dStr > prismaDateToDateString(f.toDate)) return false;
          if (term && !(e.title ?? '').toLowerCase().includes(term) && !e.content.toLowerCase().includes(term)) return false;
          return true;
        });
      },
      upsertDailySummary: async () => { throw new Error('unused'); },
      findDailySummaryByDate: async () => null,
      updateDailySummary: async () => { throw new Error('unused'); },
      listDailySummaries: async () => summaries,
    },
    safetyService,
    { financeService, tasksService, defaultCurrency: 'INR', defaultTimeZone: 'Asia/Kolkata', now: () => currentNow }
  );

  const dashboardService = new DashboardService({
    financeService,
    tasksService,
    documentsService,
    assetsService,
    journalService,
    safetyService,
    defaultCurrency: 'INR',
    defaultTimeZone: 'Asia/Kolkata',
    now: () => currentNow,
  });

  const authService = new AuthService(
    {
      findOwnerByEmail: async () => null,
      findOwnerById: async () => null,
      updateOwnerTotp: async () => {},
      countRecentOtpChallenges: async () => 0,
      createOtpChallenge: async () => { throw new Error('unused'); },
      findLatestOtpChallenge: async () => null,
      incrementOtpAttempts: async () => 0,
      consumeOtpChallenge: async () => false,
      createSession: async () => { throw new Error('unused'); },
      findSessionById: async () => null,
      findSessionByRefreshHash: async () => null,
      rotateSessionRefreshHash: async () => {},
      listSessions: async () => [],
      revokeSession: async () => false,
      createApiToken: async () => { throw new Error('unused'); },
      findApiTokenByHash: async () => null,
      touchApiToken: async () => {},
      listApiTokens: async () => [],
      revokeApiToken: async () => false,
    },
    { sendOtp: async () => {} },
    {
      ownerEmail: 'owner@example.com',
      jwtAccessSecret: 'a',
      jwtRefreshSecret: 'b',
      otpHashSecret: 'c',
      totpEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    }
  );
  authService.authenticateBearer = async () => ({
    ownerId,
    authType: 'api_token',
    scopes: ['read', 'write'],
  });

  const app = createApp(
    { nodeEnv: 'test', port: 0, corsOrigins: [], rateLimitWindowMs: 60_000, rateLimitMaxRequests: 100 },
    { authService, safetyService, financeService, tasksService, documentsService, assetsService, journalService, dashboardService }
  );

  return { app, ownerId, financeService, tasksService, documentsService, assetsService, journalService };
}

async function withServer(app, fn) {
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test('escapeCsvCell quotes commas, double quotes, and newlines safely', () => {
  assert.equal(escapeCsvCell('simple'), 'simple');
  assert.equal(escapeCsvCell('lunch, "office"\nnote'), '"lunch, ""office""\nnote"');
});

test('dashboard computes zero-LLM totals, search groups all domains including journal, and export excludes secrets', async () => {
  const h = createFullHarness();

  await h.financeService.createTransaction(h.ownerId, {
    type: 'EXPENSE', amountMinor: '45000', currency: 'INR', categoryName: 'Fuel', note: 'Bike petrol, "tank full"',
  });
  await h.financeService.createDebt(h.ownerId, {
    title: 'Bike Loan', principalMinor: '500000', currency: 'INR',
  });
  await h.tasksService.createTask(h.ownerId, { title: 'Wash bike', priority: 'LOW' });
  await h.tasksService.createReminder(h.ownerId, { title: 'Bike service reminder', dueAt: '2027-01-10T04:00:00.000Z', cadence: 'NONE' });
  await h.documentsService.prepareUpload(h.ownerId, {
    title: 'Bike RC Book', filename: 'bike-rc.pdf', category: 'vehicle', tags: ['bike'], mimeType: 'application/pdf', sizeBytes: 1024,
  });
  const bike = await h.assetsService.createAsset(h.ownerId, { name: 'Commuter Bike', category: 'vehicle', currency: 'INR' });
  await h.assetsService.upsertInsurancePolicy(h.ownerId, {
    title: 'Bike Insurance', policyType: 'vehicle', insurer: 'SafeInsure', renewalDate: '2027-02-15', assetId: bike.id, currency: 'INR',
  });
  await h.journalService.createEntry(h.ownerId, {
    title: 'Morning ride', content: 'Took the bike out early.', entryType: 'EVENT', tags: ['ride'],
  });

  await withServer(h.app, async (baseUrl) => {
    const headers = { authorization: 'Bearer test-token' };

    const dash = await (await fetch(`${baseUrl}/api/dashboard`, { headers })).json();
    assert.equal(dash.todayExpenseMinor, '45000');
    assert.equal(dash.todayJournalEntryCount, 1);
    assert.equal(dash.todaySummaryGenerated, false);
    assert.equal(dash.finance.totalOutstandingDebtMinor, '500000');
    assert.equal(dash.openTaskCount, 1);
    assert.equal(dash.upcomingReminderCount, 1);
    assert.equal(dash.upcomingRenewalCount, 1);

    const search = await (await fetch(`${baseUrl}/api/search?q=bike`, { headers })).json();
    assert.equal(search.results.finance.length, 2);
    assert.equal(search.results.tasks.length, 1);
    assert.equal(search.results.reminders.length, 1);
    assert.equal(search.results.documents.length, 1);
    assert.equal(search.results.assets.length, 1);
    assert.equal(search.results.insurance.length, 1);
    assert.equal(search.results.journal.length, 1);

    const jsonRes = await fetch(`${baseUrl}/api/export?format=json`, { headers });
    assert.equal(jsonRes.status, 200);
    assert.match(jsonRes.headers.get('content-disposition'), /attachment; filename="myverse-export-2027-01-01\.json"/);
    const jsonText = await jsonRes.text();
    assert.ok(!jsonText.includes('codeHash'));
    assert.ok(!jsonText.includes('tokenHash'));
    assert.ok(!jsonText.includes('totpSecretEnc'));
    const parsed = JSON.parse(jsonText);
    assert.equal(parsed.journal.entries.length, 1);

    const csvRes = await fetch(`${baseUrl}/api/export?format=csv`, { headers });
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-type'), /text\/csv/);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('"Bike petrol, ""tank full"""'));
    assert.ok(csvText.includes('journal,EVENT'));
  });
});
