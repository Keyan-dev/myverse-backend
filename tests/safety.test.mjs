import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../dist/app.js';
import { AuthService } from '../dist/auth/service.js';
import { redactForAudit } from '../dist/safety/redact.js';
import { SafetyService } from '../dist/safety/service.js';

function createSafetyHarness() {
  let currentNow = new Date('2027-01-01T12:00:00.000Z');
  const ownerId = randomUUID();
  const pendingRows = [];
  const activityRows = [];
  const txStore = new Map();

  const repo = {
    createPendingAction: async (data) => {
      const rec = {
        id: randomUUID(),
        ...data,
        status: 'PENDING',
        resolvedAt: null,
        createdAt: new Date(currentNow),
      };
      pendingRows.push(rec);
      return rec;
    },
    findPendingActionById: async (oId, id) =>
      pendingRows.find((r) => r.ownerId === oId && r.id === id) ?? null,
    listPendingActions: async (oId, status) =>
      pendingRows.filter((r) => r.ownerId === oId && (!status || r.status === status)),
    updatePendingActionStatus: async (id, expectedStatus, nextStatus, resolvedAt) => {
      const rec = pendingRows.find((r) => r.id === id && r.status === expectedStatus);
      if (!rec) return false;
      rec.status = nextStatus;
      rec.resolvedAt = resolvedAt;
      return true;
    },
    expireOverduePendingActions: async (oId, now) => {
      let count = 0;
      for (const rec of pendingRows) {
        if (rec.ownerId === oId && rec.status === 'PENDING' && rec.expiresAt <= now) {
          rec.status = 'EXPIRED';
          rec.resolvedAt = now;
          count += 1;
        }
      }
      return count;
    },
    createActivityLog: async (data) => {
      const rec = {
        id: randomUUID(),
        ...data,
        revertedByLogId: null,
        createdAt: new Date(currentNow),
      };
      activityRows.unshift(rec);
      return rec;
    },
    findActivityLogById: async (oId, id) =>
      activityRows.find((r) => r.ownerId === oId && r.id === id) ?? null,
    listActivityLogs: async (oId, limit, offset) =>
      activityRows.filter((r) => r.ownerId === oId).slice(offset, offset + limit),
    markActivityReverted: async (id, revertedByLogId) => {
      const rec = activityRows.find((r) => r.id === id && r.revertedByLogId === null);
      if (!rec) return false;
      rec.revertedByLogId = revertedByLogId;
      return true;
    },
  };

  const safetyService = new SafetyService(repo, {
    confirmThresholdMinor: 1_000_000n,
    pendingTtlMs: 15 * 60 * 1000,
    now: () => currentNow,
  });

  // Wire fake archive executor & undo handler.
  safetyService.registerExecutor('safety.propose_archive', async (action) => {
    const row = txStore.get(action.targetId);
    row.archivedAt = new Date(currentNow);
    return { ...row };
  });

  safetyService.registerUndoHandler('TRANSACTION', async (entry) => {
    const prev = entry.before;
    txStore.set(entry.entityId, { ...prev });
    return { restoredState: prev };
  });

  const authService = new AuthService(
    {
      findOwnerByEmail: async () => ({
        id: ownerId,
        email: 'owner@example.com',
        displayName: 'Owner',
        defaultCurrency: 'INR',
        timezone: 'Asia/Kolkata',
        totpSecretEnc: null,
        totpEnabled: false,
      }),
      findOwnerById: async () => null,
      updateOwnerTotp: async () => {},
      countRecentOtpChallenges: async () => 0,
      createOtpChallenge: async () => {
        throw new Error('unused');
      },
      findLatestOtpChallenge: async () => null,
      incrementOtpAttempts: async () => 0,
      consumeOtpChallenge: async () => false,
      createSession: async () => {
        throw new Error('unused');
      },
      findSessionById: async () => null,
      findSessionByRefreshHash: async () => null,
      rotateSessionRefreshHash: async () => {},
      listSessions: async () => [],
      revokeSession: async () => false,
      createApiToken: async () => {
        throw new Error('unused');
      },
      findApiTokenByHash: async () => null,
      touchApiToken: async () => {},
      listApiTokens: async () => [],
      revokeApiToken: async () => false,
    },
    { sendOtp: async () => {} },
    {
      ownerEmail: 'owner@example.com',
      jwtAccessSecret: 'access-secret',
      jwtRefreshSecret: 'refresh-secret',
      otpHashSecret: 'otp-secret',
      totpEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      now: () => currentNow,
    }
  );
  // Stub authenticateBearer cleanly for route scope testing.
  authService.authenticateBearer = async (header) => {
    if (header === 'Bearer confirm-token') {
      return { ownerId, authType: 'api_token', scopes: ['read', 'confirm'] };
    }
    if (header === 'Bearer read-token') {
      return { ownerId, authType: 'api_token', scopes: ['read'] };
    }
    throw Object.assign(new Error('Unauthorized'), { statusCode: 401, code: 'UNAUTHORIZED' });
  };

  const app = createApp(
    {
      nodeEnv: 'test',
      port: 0,
      corsOrigins: [],
      rateLimitWindowMs: 60_000,
      rateLimitMaxRequests: 100,
    },
    { authService, safetyService }
  );

  return {
    ownerId,
    safetyService,
    txStore,
    app,
    advanceMs: (ms) => {
      currentNow = new Date(currentNow.getTime() + ms);
    },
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

test('redactForAudit redacts secret keys and serializes BigInt/Date safely', () => {
  const out = redactForAudit({
    amountMinor: 45000n,
    occurredAt: new Date('2027-01-01T10:00:00.000Z'),
    codeHash: 'abc',
    nested: { apiKey: 'xyz', note: 'lunch' },
  });
  assert.deepEqual(out, {
    amountMinor: '45000',
    occurredAt: '2027-01-01T10:00:00.000Z',
    codeHash: '[REDACTED]',
    nested: { apiKey: '[REDACTED]', note: 'lunch' },
  });
});

test('confirmation gate threshold respects source, destructiveness, and amount', () => {
  const { safetyService } = createSafetyHarness();
  assert.equal(safetyService.shouldRequireConfirmation('MANUAL', { destructive: true }), false);
  assert.equal(safetyService.shouldRequireConfirmation('AI_AGENT', { destructive: true }), true);
  assert.equal(safetyService.shouldRequireConfirmation('MCP', { amountMinor: 1_000_000n }), true);
  assert.equal(safetyService.shouldRequireConfirmation('AI_AGENT', { amountMinor: 45_000n }), false);
});

test('propose -> confirm executes once, cancel skips execution, and expired action rejects', async () => {
  const h = createSafetyHarness();
  const txId = randomUUID();
  h.txStore.set(txId, { id: txId, amountMinor: 50000n, note: 'Lunch', archivedAt: null });

  await withServer(h.app, async (baseUrl) => {
    // 1) Propose + confirm
    const p1 = await h.safetyService.proposeAction({
      ownerId: h.ownerId,
      source: 'AI_AGENT',
      toolName: 'safety.propose_archive',
      targetType: 'TRANSACTION',
      targetId: txId,
      payload: { txId },
      summary: 'Archive lunch expense of ₹500',
    });

    // Read-only token forbidden on confirm.
    const forbidden = await fetch(`${baseUrl}/api/safety/pending/${p1.id}/confirm`, {
      method: 'POST',
      headers: { authorization: 'Bearer read-token' },
    });
    assert.equal(forbidden.status, 403);

    const confirm = await fetch(`${baseUrl}/api/safety/pending/${p1.id}/confirm`, {
      method: 'POST',
      headers: { authorization: 'Bearer confirm-token' },
    });
    assert.equal(confirm.status, 200);
    assert.ok(h.txStore.get(txId).archivedAt);

    // Double confirm rejected.
    const again = await fetch(`${baseUrl}/api/safety/pending/${p1.id}/confirm`, {
      method: 'POST',
      headers: { authorization: 'Bearer confirm-token' },
    });
    assert.equal(again.status, 409);

    // 2) Propose + cancel
    const tx2 = randomUUID();
    h.txStore.set(tx2, { id: tx2, amountMinor: 25000n, archivedAt: null });
    const p2 = await h.safetyService.proposeAction({
      ownerId: h.ownerId,
      source: 'MCP',
      toolName: 'safety.propose_archive',
      targetType: 'TRANSACTION',
      targetId: tx2,
      payload: { txId: tx2 },
      summary: 'Archive coffee expense',
    });
    const cancel = await fetch(`${baseUrl}/api/safety/pending/${p2.id}/cancel`, {
      method: 'POST',
      headers: { authorization: 'Bearer confirm-token' },
    });
    assert.equal(cancel.status, 200);
    assert.equal(h.txStore.get(tx2).archivedAt, null);

    // 3) Expired pending action rejected and marked EXPIRED
    const p3 = await h.safetyService.proposeAction({
      ownerId: h.ownerId,
      source: 'AI_AGENT',
      toolName: 'safety.propose_archive',
      targetType: 'TRANSACTION',
      targetId: tx2,
      payload: { txId: tx2 },
      summary: 'Archive expired test',
    });
    h.advanceMs(16 * 60 * 1000);
    const expired = await fetch(`${baseUrl}/api/safety/pending/${p3.id}/confirm`, {
      method: 'POST',
      headers: { authorization: 'Bearer confirm-token' },
    });
    assert.equal(expired.status, 409);
    const expiredList = await (
      await fetch(`${baseUrl}/api/safety/pending?status=EXPIRED`, {
        headers: { authorization: 'Bearer read-token' },
      })
    ).json();
    assert.equal(expiredList.actions.length, 1);
    assert.equal(expiredList.actions[0].id, p3.id);
  });
});

test('undo restores prior state, appends undo log, and prevents double-undo', async () => {
  const h = createSafetyHarness();
  const txId = randomUUID();
  h.txStore.set(txId, { id: txId, note: 'Dinner', amountMinor: 90000n });

  const logEntry = await h.safetyService.recordActivity({
    ownerId: h.ownerId,
    source: 'AI_AGENT',
    action: 'UPDATE',
    entityType: 'TRANSACTION',
    entityId: txId,
    before: { id: txId, note: 'Lunch', amountMinor: 45000n },
    after: { id: txId, note: 'Dinner', amountMinor: 90000n },
  });

  await withServer(h.app, async (baseUrl) => {
    const undo = await fetch(`${baseUrl}/api/safety/activity/${logEntry.id}/undo`, {
      method: 'POST',
      headers: { authorization: 'Bearer confirm-token' },
    });
    assert.equal(undo.status, 200);
    assert.equal(h.txStore.get(txId).note, 'Lunch');
    assert.equal(h.txStore.get(txId).amountMinor, '45000');

    const doubleUndo = await fetch(`${baseUrl}/api/safety/activity/${logEntry.id}/undo`, {
      method: 'POST',
      headers: { authorization: 'Bearer confirm-token' },
    });
    assert.equal(doubleUndo.status, 409);

    const history = await (
      await fetch(`${baseUrl}/api/safety/activity`, {
        headers: { authorization: 'Bearer read-token' },
      })
    ).json();
    assert.equal(history.entries[0].action, 'UNDO:UPDATE');
  });
});
