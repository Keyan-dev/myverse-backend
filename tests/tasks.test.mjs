import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../dist/app.js';
import { AuthService } from '../dist/auth/service.js';
import { SafetyService } from '../dist/safety/service.js';
import { TasksService } from '../dist/tasks/service.js';

function createTasksHarness() {
  const currentNow = new Date('2027-01-10T06:00:00.000Z');
  const ownerId = randomUUID();
  const tasks = [];
  const reminders = [];
  const logs = [];

  const tasksRepo = {
    createTask: async (d) => {
      const r = {
        id: randomUUID(),
        notes: null,
        dueAt: null,
        ...d,
        status: 'OPEN',
        completedAt: null,
        archivedAt: null,
        createdAt: currentNow,
        updatedAt: currentNow,
      };
      tasks.push(r);
      return r;
    },
    findTaskById: async (oId, id) => tasks.find((t) => t.ownerId === oId && t.id === id) ?? null,
    updateTask: async (_oId, id, d) => {
      const t = tasks.find((x) => x.id === id);
      Object.assign(t, d);
      return t;
    },
    listTasks: async (oId, f = {}) =>
      tasks.filter(
        (t) =>
          t.ownerId === oId &&
          (f.includeArchived || !t.archivedAt) &&
          (!f.status || t.status === f.status)
      ),
    createReminder: async (d) => {
      const r = {
        id: randomUUID(),
        linkedType: null,
        linkedId: null,
        ...d,
        status: 'ACTIVE',
        lastCompletedAt: null,
        archivedAt: null,
        createdAt: currentNow,
        updatedAt: currentNow,
      };
      reminders.push(r);
      return r;
    },
    findReminderById: async (oId, id) => reminders.find((r) => r.ownerId === oId && r.id === id) ?? null,
    updateReminder: async (_oId, id, d) => {
      const r = reminders.find((x) => x.id === id);
      Object.assign(r, d);
      return r;
    },
    listReminders: async (oId, f = {}) =>
      reminders.filter(
        (r) =>
          r.ownerId === oId &&
          (f.includeArchived || !r.archivedAt) &&
          (!f.status || r.status === f.status)
      ),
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
        logs.push(rec);
        return rec;
      },
      findActivityLogById: async () => null,
      listActivityLogs: async () => logs,
      markActivityReverted: async () => false,
    },
    { now: () => currentNow }
  );

  const tasksService = new TasksService(tasksRepo, safetyService, {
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
    { authService, safetyService, tasksService }
  );
  return { app, logs };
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

test('task lifecycle supports complete, reopen, and excludes archived tasks by default', async () => {
  const h = createTasksHarness();
  await withServer(h.app, async (baseUrl) => {
    const w = { 'content-type': 'application/json', authorization: 'Bearer write-token' };
    const r = { authorization: 'Bearer read-token' };

    const t = await (await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST', headers: w,
      body: JSON.stringify({ title: 'Pay electricity bill', priority: 'HIGH', dueAt: '2027-01-12T10:00:00.000Z' }),
    })).json();

    const done = await (await fetch(`${baseUrl}/api/tasks/${t.task.id}/complete`, { method: 'POST', headers: w })).json();
    assert.equal(done.task.status, 'DONE');
    assert.ok(done.task.completedAt);

    const openList = await (await fetch(`${baseUrl}/api/tasks?status=OPEN`, { headers: r })).json();
    assert.equal(openList.tasks.length, 0);

    const reopened = await (await fetch(`${baseUrl}/api/tasks/${t.task.id}/reopen`, { method: 'POST', headers: w })).json();
    assert.equal(reopened.task.status, 'OPEN');
    assert.equal(reopened.task.completedAt, null);

    await fetch(`${baseUrl}/api/tasks/${t.task.id}`, { method: 'DELETE', headers: w });
    const afterArchive = await (await fetch(`${baseUrl}/api/tasks`, { headers: r })).json();
    assert.equal(afterArchive.tasks.length, 0);
  });
});

test('recurring reminders advance deterministically and upcoming window orders overdue first', async () => {
  const h = createTasksHarness();
  await withServer(h.app, async (baseUrl) => {
    const w = { 'content-type': 'application/json', authorization: 'Bearer write-token' };
    const r = { authorization: 'Bearer read-token' };

    // Overdue task (2027-01-08)
    await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST', headers: w,
      body: JSON.stringify({ title: 'Overdue follow-up', dueAt: '2027-01-08T08:00:00.000Z' }),
    });

    // Far future task (>30 days out, should be excluded from 30-day window)
    await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST', headers: w,
      body: JSON.stringify({ title: 'Far future task', dueAt: '2027-04-01T08:00:00.000Z' }),
    });

    // Monthly recurring reminder (2027-01-15)
    const monthly = await (await fetch(`${baseUrl}/api/reminders`, {
      method: 'POST', headers: w,
      body: JSON.stringify({ title: 'SIP debit', dueAt: '2027-01-15T04:00:00.000Z', cadence: 'MONTHLY' }),
    })).json();

    // One-time reminder (2027-01-20)
    const once = await (await fetch(`${baseUrl}/api/reminders`, {
      method: 'POST', headers: w,
      body: JSON.stringify({ title: 'Renew passport photo', dueAt: '2027-01-20T04:00:00.000Z', cadence: 'NONE' }),
    })).json();

    const upcoming = await (await fetch(`${baseUrl}/api/tasks/upcoming?days=30`, { headers: r })).json();
    assert.equal(upcoming.items.length, 3);
    assert.equal(upcoming.items[0].title, 'Overdue follow-up');
    assert.equal(upcoming.items[0].overdue, true);
    assert.equal(upcoming.items[1].title, 'SIP debit');
    assert.equal(upcoming.items[2].title, 'Renew passport photo');

    // Completing monthly reminder advances due date & keeps ACTIVE.
    const adv = await (await fetch(`${baseUrl}/api/reminders/${monthly.reminder.id}/complete`, {
      method: 'POST', headers: w,
    })).json();
    assert.equal(adv.reminder.status, 'ACTIVE');
    assert.equal(adv.reminder.dueAt, '2027-02-15T04:00:00.000Z');
    assert.ok(adv.reminder.lastCompletedAt);

    // Completing one-time reminder marks DONE.
    const completedOnce = await (await fetch(`${baseUrl}/api/reminders/${once.reminder.id}/complete`, {
      method: 'POST', headers: w,
    })).json();
    assert.equal(completedOnce.reminder.status, 'DONE');
  });
});
