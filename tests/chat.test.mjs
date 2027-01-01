import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AiOrchestrator } from '../dist/ai/orchestrator.js';
import { buildMyVerseTools } from '../dist/ai/tools.js';
import { AiBudgetGuard } from '../dist/ai/usage.js';
import { createApp } from '../dist/app.js';
import { AssetsService } from '../dist/assets/service.js';
import { AuthService } from '../dist/auth/service.js';
import { DashboardService } from '../dist/dashboard/service.js';
import { DocumentsService } from '../dist/documents/service.js';
import { FinanceService } from '../dist/finance/service.js';
import { JournalService } from '../dist/journal/service.js';
import { SafetyService } from '../dist/safety/service.js';
import { TasksService } from '../dist/tasks/service.js';
import { prismaDateToDateString } from '../dist/utils/dates.js';

function createChatHarness() {
  const currentNow = new Date('2027-01-01T10:00:00.000Z'); // 15:30 IST
  const ownerId = randomUUID();
  const transactions = [];
  const categories = [];
  const debts = [];
  const tasks = [];
  const pendingActions = [];
  const logs = [];
  const entries = [];
  const summaries = [];
  let usageRow = null;
  let summaryLlmCalls = 0;

  const safetyService = new SafetyService(
    {
      createPendingAction: async (d) => {
        const rec = { id: randomUUID(), ...d, status: 'PENDING', resolvedAt: null, createdAt: currentNow };
        pendingActions.push(rec);
        return rec;
      },
      findPendingActionById: async (oId, id) => pendingActions.find((p) => p.ownerId === oId && p.id === id) ?? null,
      listPendingActions: async (oId, status) => pendingActions.filter((p) => p.ownerId === oId && (!status || p.status === status)),
      updatePendingActionStatus: async (id, exp, next, resolvedAt) => {
        const p = pendingActions.find((x) => x.id === id && x.status === exp);
        if (!p) return false;
        p.status = next;
        p.resolvedAt = resolvedAt;
        return true;
      },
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
      findTransactionById: async (oId, id) => transactions.find((t) => t.ownerId === oId && t.id === id) ?? null,
      updateTransaction: async (_o, id, d) => {
        const t = transactions.find((x) => x.id === id);
        Object.assign(t, d);
        return t;
      },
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
      findDebtById: async (oId, id) => debts.find((x) => x.ownerId === oId && x.id === id) ?? null,
      listDebts: async (oId) => debts.filter((x) => x.ownerId === oId && !x.archivedAt),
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
      listTasks: async () => tasks,
      createReminder: async () => { throw new Error('unused'); },
      findReminderById: async () => null,
      updateReminder: async () => { throw new Error('unused'); },
      listReminders: async () => [],
    },
    safetyService,
    { defaultTimeZone: 'Asia/Kolkata', now: () => currentNow }
  );

  const documentsService = new DocumentsService(
    {
      createDocument: async () => { throw new Error('unused'); },
      findDocumentById: async () => null,
      updateDocument: async () => { throw new Error('unused'); },
      searchDocuments: async () => [],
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
      createAsset: async () => { throw new Error('unused'); },
      findAssetById: async () => null,
      updateAsset: async () => { throw new Error('unused'); },
      listAssets: async () => [],
      createMaintenanceLog: async () => { throw new Error('unused'); },
      listMaintenanceLogs: async () => [],
      createInsurancePolicy: async () => { throw new Error('unused'); },
      findInsurancePolicyById: async () => null,
      updateInsurancePolicy: async () => { throw new Error('unused'); },
      listInsurancePolicies: async () => [],
    },
    safetyService,
    { defaultCurrency: 'INR', defaultTimeZone: 'Asia/Kolkata', now: () => currentNow }
  );

  const journalService = new JournalService(
    {
      createEntry: async (d) => {
        const e = { id: randomUUID(), title: null, mood: null, linkedType: null, linkedId: null, ...d, archivedAt: null, createdAt: currentNow, updatedAt: currentNow };
        entries.push(e);
        return e;
      },
      findEntryById: async () => null,
      updateEntry: async () => { throw new Error('unused'); },
      listEntries: async (f) =>
        entries.filter((e) => {
          const dStr = prismaDateToDateString(e.entryDate);
          if (f.fromDate && dStr < prismaDateToDateString(f.fromDate)) return false;
          if (f.toDate && dStr > prismaDateToDateString(f.toDate)) return false;
          return !e.archivedAt;
        }),
      upsertDailySummary: async (d) => {
        const dStr = prismaDateToDateString(d.summaryDate);
        const existing = summaries.find((s) => prismaDateToDateString(s.summaryDate) === dStr);
        if (existing) {
          Object.assign(existing, d);
          return existing;
        }
        const rec = { id: randomUUID(), ...d, createdAt: currentNow, updatedAt: currentNow };
        summaries.push(rec);
        return rec;
      },
      findDailySummaryByDate: async (oId, date) => {
        const dStr = prismaDateToDateString(date);
        return summaries.find((s) => s.ownerId === oId && prismaDateToDateString(s.summaryDate) === dStr) ?? null;
      },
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

  let aiOrchestrator;
  const tools = buildMyVerseTools({
    financeService,
    tasksService,
    documentsService,
    assetsService,
    journalService,
    dashboardService,
    safetyService,
    source: 'AI_AGENT',
    defaultTimeZone: 'Asia/Kolkata',
    getOrchestrator: () => aiOrchestrator,
  });

  const budgetGuard = new AiBudgetGuard(
    {
      getByDate: async () => usageRow,
      incrementUsage: async (date, u) => {
        usageRow = usageRow
          ? { date, requests: usageRow.requests + 1, inputTokens: usageRow.inputTokens + u.inputTokens, outputTokens: usageRow.outputTokens + u.outputTokens }
          : { date, requests: 1, inputTokens: u.inputTokens, outputTokens: u.outputTokens };
        return usageRow;
      },
    },
    { dailyRequestLimit: 100, dailyTokenLimit: 100000, now: () => currentNow }
  );

  let fakeTargetDebtId = null;
  const fakeProvider = {
    name: 'groq',
    modelFast: 'llama-3.1-8b-instant',
    modelStrong: 'openai/gpt-oss-120b',
    externalService: true,
    generate: async ({ messages }) => {
      const text = messages[messages.length - 1].content.toLowerCase();
      if (text.includes('450') && text.includes('lunch')) {
        return {
          reply: 'Saved ₹450 lunch expense.',
          toolCalls: [
            {
              name: 'finance.add_transaction',
              args: { type: 'EXPENSE', amountMinor: '45000', currency: 'INR', categoryName: 'Food', note: 'Lunch' },
            },
          ],
          usage: { inputTokens: 80, outputTokens: 30 },
          model: 'llama-3.1-8b-instant',
        };
      }
      if (text.includes('spent on lunch') && !text.match(/\d/)) {
        return {
          reply: 'How much did you spend on lunch?',
          toolCalls: [],
          usage: { inputTokens: 50, outputTokens: 15 },
          model: 'llama-3.1-8b-instant',
        };
      }
      if (text.includes('delete') && fakeTargetDebtId) {
        return {
          reply: 'Please confirm before archiving this debt.',
          toolCalls: [
            {
              name: 'safety.propose_archive',
              args: { targetType: 'DEBT', targetId: fakeTargetDebtId, reason: 'Owner requested delete' },
            },
          ],
          usage: { inputTokens: 70, outputTokens: 25 },
          model: 'openai/gpt-oss-120b',
        };
      }
      return { reply: 'How can I help?', toolCalls: [], usage: { inputTokens: 20, outputTokens: 10 }, model: 'llama-3.1-8b-instant' };
    },
    summarizeDay: async ({ date, statsSnapshot, entries: eList }) => {
      summaryLlmCalls += 1;
      return {
        narrative: `On ${date}, you logged ${eList.length} diary event(s) and spent ${statsSnapshot.totalExpenseMinor} minor units.`,
        highlights: eList.map((e) => e.title || e.content),
        usage: { inputTokens: 90, outputTokens: 40 },
        model: 'openai/gpt-oss-120b',
      };
    },
  };

  aiOrchestrator = new AiOrchestrator(fakeProvider, budgetGuard, tools);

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
    scopes: ['read', 'write', 'confirm'],
  });

  const app = createApp(
    { nodeEnv: 'test', port: 0, corsOrigins: [], rateLimitWindowMs: 60_000, rateLimitMaxRequests: 100 },
    { authService, safetyService, financeService, tasksService, documentsService, assetsService, journalService, dashboardService, aiOrchestrator }
  );

  return {
    app,
    ownerId,
    transactions,
    debts,
    pendingActions,
    financeService,
    journalService,
    setTargetDebtId: (id) => { fakeTargetDebtId = id; },
    getSummaryLlmCalls: () => summaryLlmCalls,
    tools,
  };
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

test('chat persists lunch expense, streams SSE, asks follow-up on missing amount, and gates destructive delete behind PendingAction', async () => {
  const h = createChatHarness();
  // Ensure no direct hard-delete tool exists anywhere in the registry.
  assert.ok(!h.tools.some((t) => /hard_delete|destroy/i.test(t.name)));

  const debt = await h.financeService.createDebt(h.ownerId, { title: 'Bike Loan', principalMinor: '500000', currency: 'INR' });
  h.setTargetDebtId(debt.id);

  await withServer(h.app, async (baseUrl) => {
    const headers = { 'content-type': 'application/json', authorization: 'Bearer test-token' };

    // 1) "I spent ₹450 on lunch today" via SSE streaming
    const sseRes = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { ...headers, accept: 'text/event-stream' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'I spent ₹450 on lunch today' }], stream: true }),
    });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type'), /text\/event-stream/);
    const sseText = await sseRes.text();
    assert.ok(sseText.includes('event: meta'));
    assert.ok(sseText.includes('event: tool_result'));
    assert.ok(sseText.includes('event: done'));
    assert.equal(h.transactions.length, 1);
    assert.equal(h.transactions[0].amountMinor, 45000n);

    // 2) Missing amount triggers follow-up question, persists nothing
    const follow = await (await fetch(`${baseUrl}/api/chat`, {
      method: 'POST', headers,
      body: JSON.stringify({ messages: [{ role: 'user', content: 'I spent on lunch' }] }),
    })).json();
    assert.equal(follow.reply, 'How much did you spend on lunch?');
    assert.equal(follow.toolResults.length, 0);
    assert.equal(h.transactions.length, 1);

    // 3) Destructive delete creates PendingAction without mutating debt
    const delRes = await (await fetch(`${baseUrl}/api/chat`, {
      method: 'POST', headers,
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Delete my Bike Loan debt' }] }),
    })).json();
    assert.equal(delRes.toolResults[0].result.requiresConfirmation, true);
    assert.equal(h.pendingActions.length, 1);
    assert.equal(h.pendingActions[0].status, 'PENDING');
    assert.equal(h.debts[0].archivedAt, null);
  });
});

test('POST /api/journal/day/:date/summarize grounds statsSnapshot, caches summary, and regenerates only on force', async () => {
  const h = createChatHarness();
  await h.financeService.createTransaction(h.ownerId, {
    type: 'EXPENSE', amountMinor: '45000', currency: 'INR', categoryName: 'Food', note: 'Lunch',
  });
  await h.journalService.createEntry(h.ownerId, {
    title: 'Shipped backend', content: 'Wired Ax LLM chat endpoint.', entryType: 'MILESTONE', tags: ['myverse'],
  });

  await withServer(h.app, async (baseUrl) => {
    const headers = { 'content-type': 'application/json', authorization: 'Bearer test-token' };

    const first = await (await fetch(`${baseUrl}/api/journal/day/2027-01-01/summarize`, {
      method: 'POST', headers, body: JSON.stringify({}),
    })).json();
    assert.equal(first.cached, false);
    assert.equal(first.summary.statsSnapshot.totalExpenseMinor, '45000');
    assert.ok(first.summary.narrative.includes('45000'));
    assert.equal(h.getSummaryLlmCalls(), 1);

    // Second call returns cached summary without burning tokens.
    const second = await (await fetch(`${baseUrl}/api/journal/day/2027-01-01/summarize`, {
      method: 'POST', headers, body: JSON.stringify({}),
    })).json();
    assert.equal(second.cached, true);
    assert.equal(h.getSummaryLlmCalls(), 1);

    // forceRegenerate invokes LLM again.
    const regen = await (await fetch(`${baseUrl}/api/journal/day/2027-01-01/summarize`, {
      method: 'POST', headers, body: JSON.stringify({ forceRegenerate: true }),
    })).json();
    assert.equal(regen.cached, false);
    assert.equal(h.getSummaryLlmCalls(), 2);
  });
});
