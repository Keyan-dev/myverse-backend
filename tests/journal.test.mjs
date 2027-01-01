import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../dist/app.js';
import { AuthService } from '../dist/auth/service.js';
import { FinanceService } from '../dist/finance/service.js';
import { JournalService } from '../dist/journal/service.js';
import { SafetyService } from '../dist/safety/service.js';
import { TasksService } from '../dist/tasks/service.js';
import { prismaDateToDateString } from '../dist/utils/dates.js';

function createJournalHarness() {
  // 2026-12-31 19:00 UTC === 2027-01-01 00:30 IST
  const currentNow = new Date('2026-12-31T19:00:00.000Z');
  const ownerId = randomUUID();
  const entries = [];
  const summaries = [];
  const transactions = [];
  const categories = [];
  const tasks = [];
  const reminders = [];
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
        logs.push(rec);
        return rec;
      },
      findActivityLogById: async () => null,
      listActivityLogs: async () => logs,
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
      createDebt: async () => { throw new Error('unused'); },
      findDebtById: async () => null,
      listDebts: async () => [],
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
      findTaskById: async (oId, id) => tasks.find((t) => t.ownerId === oId && t.id === id) ?? null,
      updateTask: async (_oId, id, d) => {
        const t = tasks.find((x) => x.id === id);
        Object.assign(t, d);
        return t;
      },
      listTasks: async (oId) => tasks.filter((t) => t.ownerId === oId && !t.archivedAt),
      createReminder: async (d) => {
        const r = { id: randomUUID(), linkedType: null, linkedId: null, ...d, status: 'ACTIVE', lastCompletedAt: null, archivedAt: null, createdAt: currentNow, updatedAt: currentNow };
        reminders.push(r);
        return r;
      },
      findReminderById: async () => null,
      updateReminder: async () => { throw new Error('unused'); },
      listReminders: async (oId) => reminders.filter((r) => r.ownerId === oId && !r.archivedAt),
    },
    safetyService,
    { defaultTimeZone: 'Asia/Kolkata', now: () => currentNow }
  );

  const journalRepo = {
    createEntry: async (d) => {
      const r = { id: randomUUID(), title: null, mood: null, linkedType: null, linkedId: null, ...d, archivedAt: null, createdAt: currentNow, updatedAt: currentNow };
      entries.push(r);
      return r;
    },
    findEntryById: async (oId, id) => entries.find((e) => e.ownerId === oId && e.id === id) ?? null,
    updateEntry: async (_oId, id, d) => {
      const e = entries.find((x) => x.id === id);
      Object.assign(e, d);
      return e;
    },
    listEntries: async (f) => {
      const term = f.q?.trim().toLowerCase();
      return entries.filter((e) => {
        if (e.ownerId !== f.ownerId) return false;
        if (!f.includeArchived && e.archivedAt) return false;
        if (f.entryType && e.entryType !== f.entryType) return false;
        if (f.tag && !e.tags.includes(f.tag)) return false;
        const dStr = prismaDateToDateString(e.entryDate);
        if (f.fromDate && dStr < prismaDateToDateString(f.fromDate)) return false;
        if (f.toDate && dStr > prismaDateToDateString(f.toDate)) return false;
        if (term) {
          const hit =
            (e.title ?? '').toLowerCase().includes(term) ||
            e.content.toLowerCase().includes(term) ||
            e.tags.some((t) => t.includes(term));
          if (!hit) return false;
        }
        return true;
      });
    },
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
    updateDailySummary: async (_oId, date, d) => {
      const dStr = prismaDateToDateString(date);
      const s = summaries.find((x) => prismaDateToDateString(x.summaryDate) === dStr);
      Object.assign(s, d);
      return s;
    },
    listDailySummaries: async (oId, f = {}) => {
      const term = f.q?.trim().toLowerCase();
      return summaries.filter((s) => {
        if (s.ownerId !== oId) return false;
        const dStr = prismaDateToDateString(s.summaryDate);
        if (f.fromDate && dStr < prismaDateToDateString(f.fromDate)) return false;
        if (f.toDate && dStr > prismaDateToDateString(f.toDate)) return false;
        if (term && !s.narrative.toLowerCase().includes(term)) return false;
        return true;
      });
    },
  };

  const journalService = new JournalService(journalRepo, safetyService, {
    financeService,
    tasksService,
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
  authService.authenticateBearer = async (header) => {
    if (header === 'Bearer write-token') return { ownerId, authType: 'api_token', scopes: ['read', 'write'] };
    if (header === 'Bearer read-token') return { ownerId, authType: 'api_token', scopes: ['read'] };
    throw Object.assign(new Error('Unauthorized'), { statusCode: 401, code: 'UNAUTHORIZED' });
  };

  const app = createApp(
    { nodeEnv: 'test', port: 0, corsOrigins: [], rateLimitWindowMs: 60_000, rateLimitMaxRequests: 100 },
    { authService, safetyService, financeService, tasksService, journalService }
  );

  return { app, ownerId, journalService, logs };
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

test('journal groups entries by Asia/Kolkata local day, builds unified day view, searches, and preserves statsSnapshot on edit', async () => {
  const h = createJournalHarness();
  await withServer(h.app, async (baseUrl) => {
    const w = { 'content-type': 'application/json', authorization: 'Bearer write-token' };
    const r = { authorization: 'Bearer read-token' };

    // Add daily event at 00:30 IST (2026-12-31T19:00Z) -> must land on 2027-01-01.
    const e1 = await (await fetch(`${baseUrl}/api/journal/entries`, {
      method: 'POST', headers: w,
      body: JSON.stringify({ title: 'Mock interview', content: 'Completed system design mock.', tags: ['Career', 'Interview'], mood: 'Focused' }),
    })).json();
    assert.equal(e1.entry.entryDate, '2027-01-01');

    // Add + archive another entry -> must be excluded from day view.
    const e2 = await (await fetch(`${baseUrl}/api/journal/entries`, {
      method: 'POST', headers: w,
      body: JSON.stringify({ content: 'Temporary draft note' }),
    })).json();
    await fetch(`${baseUrl}/api/journal/entries/${e2.entry.id}`, { method: 'DELETE', headers: w });

    // Add a daily expense and complete a task on 2027-01-01 IST.
    await fetch(`${baseUrl}/api/finance/transactions`, {
      method: 'POST', headers: w,
      body: JSON.stringify({ type: 'EXPENSE', amountMinor: '45000', categoryName: 'Food', note: 'Lunch' }),
    });
    const task = await (await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST', headers: w,
      body: JSON.stringify({ title: 'Revise system design notes' }),
    })).json();
    await fetch(`${baseUrl}/api/tasks/${task.task.id}/complete`, { method: 'POST', headers: w });

    // Unified day view combines events + exact expense + completed task.
    const day = await (await fetch(`${baseUrl}/api/journal/day/2027-01-01`, { headers: r })).json();
    assert.equal(day.entries.length, 1);
    assert.equal(day.statsSnapshot.totalExpenseMinor, '45000');
    assert.equal(day.statsSnapshot.completedTaskCount, 1);
    assert.equal(day.statsSnapshot.journalEntryCount, 1);

    // Search by keyword matches.
    const search = await (await fetch(`${baseUrl}/api/journal/entries?q=interview&from=2027-01-01&to=2027-01-02`, { headers: r })).json();
    assert.equal(search.entries.length, 1);

    // Save generated summary, then owner edits narrative -> statsSnapshot MUST remain intact.
    await h.journalService.saveGeneratedSummary(h.ownerId, {
      date: '2027-01-01',
      narrative: 'Initial AI narrative.',
      highlights: ['Mock interview'],
      statsSnapshot: day.statsSnapshot,
      generatedByModel: 'llama-3.1-8b-instant',
    });

    const edited = await (await fetch(`${baseUrl}/api/journal/summaries/2027-01-01`, {
      method: 'PATCH', headers: w,
      body: JSON.stringify({ narrative: 'Owner-refined narrative.', highlights: ['Mock interview', 'Lunch'] }),
    })).json();
    assert.equal(edited.summary.editedByOwner, true);
    assert.equal(edited.summary.narrative, 'Owner-refined narrative.');
    assert.deepEqual(edited.summary.statsSnapshot, day.statsSnapshot);

    assert.ok(h.logs.some((l) => l.entityType === 'JOURNAL_ENTRY' && l.action === 'ARCHIVE'));
    assert.ok(h.logs.some((l) => l.entityType === 'DAILY_SUMMARY' && l.action === 'UPDATE'));
  });
});
