import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../dist/app.js';
import { AssetsService } from '../dist/assets/service.js';
import { AuthService } from '../dist/auth/service.js';
import { SafetyService } from '../dist/safety/service.js';

function createAssetsHarness() {
  // 2027-02-01 IST
  const currentNow = new Date('2027-02-01T06:00:00.000Z');
  const ownerId = randomUUID();
  const assets = [];
  const maint = [];
  const policies = [];
  const logs = [];

  const repo = {
    createAsset: async (d) => {
      const r = {
        id: randomUUID(),
        purchaseDate: null,
        purchaseCostMinor: null,
        identifier: null,
        metadata: null,
        ...d,
        archivedAt: null,
        createdAt: currentNow,
        updatedAt: currentNow,
      };
      assets.push(r);
      return r;
    },
    findAssetById: async (oId, id) => assets.find((a) => a.ownerId === oId && a.id === id) ?? null,
    updateAsset: async (_oId, id, d) => {
      const a = assets.find((x) => x.id === id);
      Object.assign(a, d);
      return a;
    },
    listAssets: async (oId, inc) => assets.filter((a) => a.ownerId === oId && (inc || !a.archivedAt)),
    createMaintenanceLog: async (d) => {
      const r = {
        id: randomUUID(),
        costMinor: null,
        notes: null,
        ...d,
        archivedAt: null,
        createdAt: currentNow,
        updatedAt: currentNow,
      };
      maint.push(r);
      return r;
    },
    listMaintenanceLogs: async (oId, assetId) =>
      maint.filter((m) => m.ownerId === oId && m.assetId === assetId && !m.archivedAt),
    createInsurancePolicy: async (d) => {
      const r = {
        id: randomUUID(),
        policyNumber: null,
        coverageMinor: null,
        premiumMinor: null,
        startDate: null,
        assetId: null,
        metadata: null,
        ...d,
        archivedAt: null,
        createdAt: currentNow,
        updatedAt: currentNow,
      };
      policies.push(r);
      return r;
    },
    findInsurancePolicyById: async (oId, id) =>
      policies.find((p) => p.ownerId === oId && p.id === id) ?? null,
    updateInsurancePolicy: async (_oId, id, d) => {
      const p = policies.find((x) => x.id === id);
      Object.assign(p, d);
      return p;
    },
    listInsurancePolicies: async (oId, inc) =>
      policies.filter((p) => p.ownerId === oId && (inc || !p.archivedAt)),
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

  const assetsService = new AssetsService(repo, safetyService, {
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
    { authService, safetyService, assetsService }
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

test('assets compute exact maintenance spend and insurance filters 60-day renewals', async () => {
  const h = createAssetsHarness();
  await withServer(h.app, async (baseUrl) => {
    const w = { 'content-type': 'application/json', authorization: 'Bearer write-token' };
    const r = { authorization: 'Bearer read-token' };

    // Read-only blocked on write.
    const ro = await fetch(`${baseUrl}/api/assets`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer read-token' },
      body: JSON.stringify({ name: 'Bike', category: 'vehicle' }),
    });
    assert.equal(ro.status, 403);

    const bike = await (await fetch(`${baseUrl}/api/assets`, {
      method: 'POST', headers: w,
      body: JSON.stringify({ name: 'Commuter Bike', category: 'Vehicle', purchaseCostMinor: '12000000' }),
    })).json();

    await fetch(`${baseUrl}/api/assets/${bike.asset.id}/maintenance`, {
      method: 'POST', headers: w,
      body: JSON.stringify({ title: 'Engine oil', costMinor: '125050', servicedAt: '2026-12-10' }),
    });
    await fetch(`${baseUrl}/api/assets/${bike.asset.id}/maintenance`, {
      method: 'POST', headers: w,
      body: JSON.stringify({ title: 'Brake pads', costMinor: '250000', servicedAt: '2027-01-15' }),
    });

    const maint = await (await fetch(`${baseUrl}/api/assets/${bike.asset.id}/maintenance`, { headers: r })).json();
    assert.equal(maint.logs.length, 2);
    assert.equal(maint.totalMaintenanceMinor, '375050');
    assert.equal(maint.formattedTotalMaintenance, '₹3,750.50');

    // Overdue policy (2027-01-25)
    await fetch(`${baseUrl}/api/insurance`, {
      method: 'POST', headers: w,
      body: JSON.stringify({
        title: 'Health Check Policy', policyType: 'health', insurer: 'Insurer A', renewalDate: '2027-01-25',
      }),
    });
    // Due within 60 days (2027-03-15), linked to bike
    await fetch(`${baseUrl}/api/insurance`, {
      method: 'POST', headers: w,
      body: JSON.stringify({
        title: 'Bike Insurance', policyType: 'vehicle', insurer: 'Insurer B', renewalDate: '2027-03-15', assetId: bike.asset.id,
      }),
    });
    // Far future (>60 days)
    await fetch(`${baseUrl}/api/insurance`, {
      method: 'POST', headers: w,
      body: JSON.stringify({
        title: 'Laptop Extended Warranty', policyType: 'gadget', insurer: 'Insurer C', renewalDate: '2027-10-01',
      }),
    });

    const renewals = await (await fetch(`${baseUrl}/api/insurance/upcoming-renewals?days=60`, { headers: r })).json();
    assert.equal(renewals.policies.length, 2);
    assert.equal(renewals.policies[0].title, 'Health Check Policy');
    assert.equal(renewals.policies[0].overdue, true);
    assert.equal(renewals.policies[1].title, 'Bike Insurance');
    assert.equal(renewals.policies[1].assetId, bike.asset.id);
    assert.equal(renewals.policies[1].overdue, false);

    assert.ok(h.logs.some((l) => l.entityType === 'INSURANCE_POLICY' && l.action === 'CREATE'));
  });
});
