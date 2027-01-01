import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../dist/app.js';
import { AuthService } from '../dist/auth/service.js';
import { FinanceService } from '../dist/finance/service.js';
import { SafetyService } from '../dist/safety/service.js';

function createFinanceHarness() {
  // 2026-12-31 19:00 UTC === 2027-01-01 00:30 IST
  const currentNow = new Date('2026-12-31T19:00:00.000Z');
  const ownerId = randomUUID();
  const accounts = [];
  const categories = [];
  const transactions = [];
  const debts = [];
  const rules = [];
  const activityLogs = [];

  const financeRepo = {
    createAccount: async (d) => {
      const r = { id: randomUUID(), ...d, archivedAt: null, createdAt: currentNow, updatedAt: currentNow };
      accounts.push(r);
      return r;
    },
    listAccounts: async (oId, inc) => accounts.filter((a) => a.ownerId === oId && (inc || !a.archivedAt)),
    findAccountById: async (oId, id) => accounts.find((a) => a.ownerId === oId && a.id === id) ?? null,
    archiveAccount: async (oId, id, archivedAt) => {
      const a = accounts.find((x) => x.ownerId === oId && x.id === id);
      if (!a) return null;
      a.archivedAt = archivedAt;
      return a;
    },
    createCategory: async (d) => {
      const r = { id: randomUUID(), ...d, color: d.color ?? null, archivedAt: null, createdAt: currentNow, updatedAt: currentNow };
      categories.push(r);
      return r;
    },
    listCategories: async (oId, kind) =>
      categories.filter((c) => c.ownerId === oId && !c.archivedAt && (!kind || c.kind === kind)),
    findCategoryByName: async (oId, name, kind) =>
      categories.find(
        (c) => c.ownerId === oId && c.kind === kind && !c.archivedAt && c.name.toLowerCase() === name.toLowerCase()
      ) ?? null,
    createTransaction: async (d) => {
      const r = {
        id: randomUUID(),
        accountId: null,
        categoryId: null,
        note: null,
        debtId: null,
        recurringRuleId: null,
        ...d,
        archivedAt: null,
        createdAt: currentNow,
        updatedAt: currentNow,
      };
      transactions.push(r);
      return r;
    },
    findTransactionById: async (oId, id) => transactions.find((t) => t.ownerId === oId && t.id === id) ?? null,
    updateTransaction: async (_oId, id, d) => {
      const t = transactions.find((x) => x.id === id);
      Object.assign(t, d);
      return t;
    },
    listTransactions: async (f) =>
      transactions.filter((t) => {
        if (t.ownerId !== f.ownerId) return false;
        if (!f.includeArchived && t.archivedAt) return false;
        if (f.type && t.type !== f.type) return false;
        if (f.categoryId && t.categoryId !== f.categoryId) return false;
        if (f.accountId && t.accountId !== f.accountId) return false;
        if (f.fromUtc && t.occurredAt < f.fromUtc) return false;
        if (f.toUtcExclusive && t.occurredAt >= f.toUtcExclusive) return false;
        return true;
      }),
    createDebt: async (d) => {
      const r = {
        id: randomUUID(),
        lender: null,
        interestRateBps: null,
        dueDate: null,
        note: null,
        ...d,
        status: 'ACTIVE',
        archivedAt: null,
        createdAt: currentNow,
        updatedAt: currentNow,
      };
      debts.push(r);
      return r;
    },
    findDebtById: async (oId, id) => debts.find((x) => x.ownerId === oId && x.id === id) ?? null,
    listDebts: async (oId, inc) => debts.filter((x) => x.ownerId === oId && (inc || !x.archivedAt)),
    recordDebtPaymentAtomic: async (d) => {
      const debt = debts.find((x) => x.id === d.debtId);
      debt.remainingMinor = d.nextRemainingMinor;
      debt.status = d.nextStatus;
      const transaction = {
        id: randomUUID(),
        ownerId: d.ownerId,
        accountId: d.accountId ?? null,
        categoryId: null,
        type: 'DEBT_PAYMENT',
        amountMinor: d.amountMinor,
        currency: d.currency,
        occurredAt: d.occurredAt,
        note: d.note ?? null,
        debtId: d.debtId,
        recurringRuleId: null,
        archivedAt: null,
        createdAt: currentNow,
        updatedAt: currentNow,
      };
      transactions.push(transaction);
      return { debt, transaction };
    },
    createRecurringRule: async (d) => {
      const r = { id: randomUUID(), ...d, archivedAt: null, createdAt: currentNow, updatedAt: currentNow };
      rules.push(r);
      return r;
    },
    findRecurringRuleById: async (oId, id) => rules.find((x) => x.ownerId === oId && x.id === id) ?? null,
    listRecurringRules: async (oId) => rules.filter((x) => x.ownerId === oId && !x.archivedAt),
    updateRecurringNextDueDate: async (_oId, id, nextDueDate) => {
      const r = rules.find((x) => x.id === id);
      r.nextDueDate = nextDueDate;
      return r;
    },
  };

  const safetyService = new SafetyService(
    {
      createPendingAction: async () => { throw new Error('unused'); },
      findPendingActionById: async () => null,
      listPendingActions: async () => [],
      updatePendingActionStatus: async () => false,
      expireOverduePendingActions: async () => 0,
      createActivityLog: async (d) => {
        const rec = { id: randomUUID(), ...d, revertedByLogId: null, createdAt: currentNow };
        activityLogs.push(rec);
        return rec;
      },
      findActivityLogById: async () => null,
      listActivityLogs: async () => activityLogs,
      markActivityReverted: async () => false,
    },
    { now: () => currentNow }
  );

  const financeService = new FinanceService(financeRepo, safetyService, {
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
      jwtAccessSecret: 'access',
      jwtRefreshSecret: 'refresh',
      otpHashSecret: 'otp',
      totpEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    }
  );
  authService.authenticateBearer = async (header) => {
    if (header === 'Bearer write-token') {
      return { ownerId, authType: 'api_token', scopes: ['read', 'write'] };
    }
    if (header === 'Bearer read-token') {
      return { ownerId, authType: 'api_token', scopes: ['read'] };
    }
    throw Object.assign(new Error('Unauthorized'), { statusCode: 401, code: 'UNAUTHORIZED' });
  };

  const app = createApp(
    { nodeEnv: 'test', port: 0, corsOrigins: [], rateLimitWindowMs: 60_000, rateLimitMaxRequests: 100 },
    { authService, safetyService, financeService }
  );

  return { app, activityLogs };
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

test('daily expenses default to Asia/Kolkata today, compute exact breakdown, and emit audit logs', async () => {
  const h = createFinanceHarness();
  await withServer(h.app, async (baseUrl) => {
    const headers = { 'content-type': 'application/json', authorization: 'Bearer write-token' };

    // Read-only token blocked on write.
    const blocked = await fetch(`${baseUrl}/api/finance/transactions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer read-token' },
      body: JSON.stringify({ type: 'EXPENSE', amountMinor: '45000', categoryName: 'Food' }),
    });
    assert.equal(blocked.status, 403);

    // Invalid amount rejected.
    const invalid = await fetch(`${baseUrl}/api/finance/transactions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ type: 'EXPENSE', amountMinor: '0', categoryName: 'Food' }),
    });
    assert.equal(invalid.status, 400);

    // Two Food expenses + one Transport expense at 00:30 IST on 2027-01-01.
    const t1 = await (await fetch(`${baseUrl}/api/finance/transactions`, {
      method: 'POST', headers,
      body: JSON.stringify({ type: 'EXPENSE', amountMinor: '45050', categoryName: 'Food', note: 'Lunch' }),
    })).json();
    assert.equal(t1.transaction.localDate, '2027-01-01');
    assert.equal(t1.transaction.formattedAmount, '₹450.50');

    await fetch(`${baseUrl}/api/finance/transactions`, {
      method: 'POST', headers,
      body: JSON.stringify({ type: 'EXPENSE', amountMinor: '14950', categoryName: 'food', note: 'Tea' }),
    });
    const archivedTx = await (await fetch(`${baseUrl}/api/finance/transactions`, {
      method: 'POST', headers,
      body: JSON.stringify({ type: 'EXPENSE', amountMinor: '99900', categoryName: 'Mistake' }),
    })).json();
    await fetch(`${baseUrl}/api/finance/transactions/${archivedTx.transaction.id}`, {
      method: 'DELETE', headers: { authorization: 'Bearer write-token' },
    });

    const daily = await (await fetch(`${baseUrl}/api/finance/daily-summary`, {
      headers: { authorization: 'Bearer read-token' },
    })).json();
    assert.equal(daily.date, '2027-01-01');
    assert.equal(daily.totalExpenseMinor, '60000');
    assert.equal(daily.formattedTotalExpense, '₹600.00');
    assert.equal(daily.expenseCount, 2);
    assert.equal(daily.breakdown.length, 1);
    assert.equal(daily.breakdown[0].categoryName, 'Food');
    assert.equal(daily.breakdown[0].totalMinor, '60000');

    // Audit entries recorded (category auto-create + 3 creates + 1 archive).
    assert.ok(h.activityLogs.some((l) => l.entityType === 'TRANSACTION' && l.action === 'ARCHIVE'));
  });
});

test('debts decrement atomically, guard overpayments, and mark PAID at zero', async () => {
  const h = createFinanceHarness();
  await withServer(h.app, async (baseUrl) => {
    const headers = { 'content-type': 'application/json', authorization: 'Bearer write-token' };
    const created = await (await fetch(`${baseUrl}/api/finance/debts`, {
      method: 'POST', headers,
      body: JSON.stringify({ title: 'Bike Loan', principalMinor: '100000' }),
    })).json();
    const debtId = created.debt.id;

    // Overpayment rejected by default.
    const over = await fetch(`${baseUrl}/api/finance/debts/pay`, {
      method: 'POST', headers,
      body: JSON.stringify({ debtId, amountMinor: '150000' }),
    });
    assert.equal(over.status, 400);

    // Partial payment decrements remaining balance.
    const p1 = await (await fetch(`${baseUrl}/api/finance/debts/pay`, {
      method: 'POST', headers,
      body: JSON.stringify({ debtId, amountMinor: '40000' }),
    })).json();
    assert.equal(p1.debt.remainingMinor, '60000');
    assert.equal(p1.debt.status, 'ACTIVE');

    // Final payment marks PAID.
    const p2 = await (await fetch(`${baseUrl}/api/finance/debts/pay`, {
      method: 'POST', headers,
      body: JSON.stringify({ debtId, amountMinor: '60000' }),
    })).json();
    assert.equal(p2.debt.remainingMinor, '0');
    assert.equal(p2.debt.status, 'PAID');

    const debts = await (await fetch(`${baseUrl}/api/finance/debts`, {
      headers: { authorization: 'Bearer read-token' },
    })).json();
    assert.equal(debts.totalOutstandingMinor, '0');
  });
});

test('recurring rules advance month-end dates deterministically', async () => {
  const h = createFinanceHarness();
  await withServer(h.app, async (baseUrl) => {
    const headers = { 'content-type': 'application/json', authorization: 'Bearer write-token' };
    const rule = await (await fetch(`${baseUrl}/api/finance/recurring`, {
      method: 'POST', headers,
      body: JSON.stringify({
        title: 'Monthly Salary',
        type: 'INCOME',
        amountMinor: '7500000',
        cadence: 'MONTHLY',
        dayOfMonth: 31,
        nextDueDate: '2027-01-31',
      }),
    })).json();

    const feb = await (await fetch(`${baseUrl}/api/finance/recurring/${rule.rule.id}/advance`, {
      method: 'POST', headers,
    })).json();
    assert.equal(feb.rule.nextDueDate, '2027-02-28');

    const mar = await (await fetch(`${baseUrl}/api/finance/recurring/${rule.rule.id}/advance`, {
      method: 'POST', headers,
    })).json();
    assert.equal(mar.rule.nextDueDate, '2027-03-31');
  });
});
