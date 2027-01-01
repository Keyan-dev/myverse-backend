import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../dist/app.js';
import { computeTotpAt } from '../dist/auth/crypto.js';
import { AuthService } from '../dist/auth/service.js';

function createInMemoryAuthHarness(ownerEmail = 'owner@example.com') {
  let currentNow = new Date('2027-01-01T10:00:00.000Z');
  const sentEmails = [];
  const owner = {
    id: randomUUID(),
    email: ownerEmail,
    displayName: 'Owner',
    defaultCurrency: 'INR',
    timezone: 'Asia/Kolkata',
    totpSecretEnc: null,
    totpEnabled: false,
  };
  const challenges = [];
  const sessions = [];
  const tokens = [];

  const repo = {
    findOwnerByEmail: async (email) => (email === owner.email ? owner : null),
    findOwnerById: async (id) => (id === owner.id ? owner : null),
    updateOwnerTotp: async (id, data) => {
      if (id === owner.id) {
        owner.totpSecretEnc = data.totpSecretEnc;
        owner.totpEnabled = data.totpEnabled;
      }
    },
    countRecentOtpChallenges: async (email, since) =>
      challenges.filter((c) => c.email === email && c.createdAt >= since).length,
    createOtpChallenge: async (data) => {
      const rec = {
        id: randomUUID(),
        ...data,
        attempts: 0,
        consumedAt: null,
        createdAt: new Date(currentNow),
      };
      challenges.push(rec);
      return rec;
    },
    findLatestOtpChallenge: async (email) => {
      const matching = challenges.filter((c) => c.email === email);
      return matching.length > 0 ? matching[matching.length - 1] : null;
    },
    incrementOtpAttempts: async (id) => {
      const rec = challenges.find((c) => c.id === id);
      rec.attempts += 1;
      return rec.attempts;
    },
    consumeOtpChallenge: async (id, consumedAt) => {
      const rec = challenges.find((c) => c.id === id);
      if (!rec || rec.consumedAt !== null) return false;
      rec.consumedAt = consumedAt;
      return true;
    },
    createSession: async (data) => {
      const rec = {
        id: randomUUID(),
        ownerId: data.ownerId,
        refreshTokenHash: data.refreshTokenHash,
        deviceLabel: data.deviceLabel ?? null,
        expiresAt: data.expiresAt,
        revokedAt: null,
        lastUsedAt: new Date(currentNow),
        createdAt: new Date(currentNow),
      };
      sessions.push(rec);
      return rec;
    },
    findSessionById: async (id) => sessions.find((s) => s.id === id) ?? null,
    findSessionByRefreshHash: async (hash) =>
      sessions.find((s) => s.refreshTokenHash === hash) ?? null,
    rotateSessionRefreshHash: async (id, nextHash, nextExpiresAt, now) => {
      const s = sessions.find((x) => x.id === id);
      s.refreshTokenHash = nextHash;
      s.expiresAt = nextExpiresAt;
      s.lastUsedAt = now;
    },
    listSessions: async (ownerId) => sessions.filter((s) => s.ownerId === ownerId),
    revokeSession: async (ownerId, id, revokedAt) => {
      const s = sessions.find((x) => x.ownerId === ownerId && x.id === id && x.revokedAt === null);
      if (!s) return false;
      s.revokedAt = revokedAt;
      return true;
    },
    createApiToken: async (data) => {
      const rec = {
        id: randomUUID(),
        ownerId: data.ownerId,
        name: data.name,
        tokenHash: data.tokenHash,
        scopes: data.scopes,
        expiresAt: data.expiresAt ?? null,
        revokedAt: null,
        lastUsedAt: null,
        createdAt: new Date(currentNow),
      };
      tokens.push(rec);
      return rec;
    },
    findApiTokenByHash: async (hash) => tokens.find((t) => t.tokenHash === hash) ?? null,
    touchApiToken: async (id, now) => {
      const t = tokens.find((x) => x.id === id);
      if (t) t.lastUsedAt = now;
    },
    listApiTokens: async (ownerId) => tokens.filter((t) => t.ownerId === ownerId),
    revokeApiToken: async (ownerId, id, revokedAt) => {
      const t = tokens.find((x) => x.ownerId === ownerId && x.id === id && x.revokedAt === null);
      if (!t) return false;
      t.revokedAt = revokedAt;
      return true;
    },
  };

  const emailSender = {
    sendOtp: async (email, code, expiresInMinutes) => {
      sentEmails.push({ email, code, expiresInMinutes });
    },
  };

  const authService = new AuthService(repo, emailSender, {
    ownerEmail,
    jwtAccessSecret: 'test-access-secret-0123456789abcdef',
    jwtRefreshSecret: 'test-refresh-secret-0123456789abcdef',
    otpHashSecret: 'test-otp-secret-0123456789abcdef',
    totpEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    now: () => currentNow,
  });

  const app = createApp(
    {
      nodeEnv: 'test',
      port: 0,
      corsOrigins: [],
      rateLimitWindowMs: 60_000,
      rateLimitMaxRequests: 200,
    },
    { authService }
  );

  return {
    app,
    sentEmails,
    challenges,
    advanceMs: (ms) => {
      currentNow = new Date(currentNow.getTime() + ms);
    },
    getNow: () => currentNow,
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

test('OTP sign-in flow: valid OTP issues tokens, hashed at rest, and reused OTP fails', async () => {
  const h = createInMemoryAuthHarness();
  await withServer(h.app, async (baseUrl) => {
    const reqRes = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com' }),
    });
    assert.equal(reqRes.status, 200);
    assert.equal(h.sentEmails.length, 1);

    const { code } = h.sentEmails[0];
    assert.match(code, /^\d{6}$/);
    // Raw OTP is never stored in database records.
    assert.notEqual(h.challenges[0].codeHash, code);

    const verifyRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com', code, deviceLabel: 'Test Phone' }),
    });
    assert.equal(verifyRes.status, 200);
    const tokens = await verifyRes.json();
    assert.ok(tokens.accessToken);
    assert.ok(tokens.refreshToken);
    assert.equal(tokens.expiresInSeconds, 900);

    // Reusing the consumed OTP must fail.
    const reuseRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com', code }),
    });
    assert.equal(reuseRes.status, 401);
  });
});

test('unknown email returns generic response without sending email', async () => {
  const h = createInMemoryAuthHarness();
  await withServer(h.app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'stranger@example.com' }),
    });
    assert.equal(res.status, 200);
    assert.equal(h.sentEmails.length, 0);
  });
});

test('expired OTP is rejected and 5 wrong attempts trigger rate limit', async () => {
  const h = createInMemoryAuthHarness();
  await withServer(h.app, async (baseUrl) => {
    await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com' }),
    });
    const firstCode = h.sentEmails[0].code;
    h.advanceMs(11 * 60 * 1000);

    const expired = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com', code: firstCode }),
    });
    assert.equal(expired.status, 401);

    // Fresh challenge, then 5 wrong attempts.
    await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com' }),
    });
    const realCode = h.sentEmails[1].code;
    const wrongCode = realCode === '000000' ? '111111' : '000000';

    for (let i = 0; i < 4; i += 1) {
      const r = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner@example.com', code: wrongCode }),
      });
      assert.equal(r.status, 401);
    }
    const fifth = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com', code: wrongCode }),
    });
    assert.equal(fifth.status, 429);
  });
});

test('OTP issuance rate limit blocks excessive requests', async () => {
  const h = createInMemoryAuthHarness();
  await withServer(h.app, async (baseUrl) => {
    for (let i = 0; i < 5; i += 1) {
      const r = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner@example.com' }),
      });
      assert.equal(r.status, 200);
    }
    const blocked = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com' }),
    });
    assert.equal(blocked.status, 429);
  });
});

test('refresh rotates token, revoked session blocks access JWT, and read-only API token enforces scopes', async () => {
  const h = createInMemoryAuthHarness();
  await withServer(h.app, async (baseUrl) => {
    await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com' }),
    });
    const login = await (
      await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner@example.com', code: h.sentEmails[0].code }),
      })
    ).json();

    // Rotate refresh token.
    const rotated = await (
      await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: login.refreshToken }),
      })
    ).json();
    assert.notEqual(rotated.refreshToken, login.refreshToken);

    const oldRefresh = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: login.refreshToken }),
    });
    assert.equal(oldRefresh.status, 401);

    // Create a read-only MCP API token.
    const tokenRes = await fetch(`${baseUrl}/api/auth/tokens`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${rotated.accessToken}`,
      },
      body: JSON.stringify({ name: 'readonly-mcp', scopes: ['read'] }),
    });
    assert.equal(tokenRes.status, 201);
    const createdToken = await tokenRes.json();

    // Read endpoint allowed.
    const readOk = await fetch(`${baseUrl}/api/auth/sessions`, {
      headers: { authorization: `Bearer ${createdToken.token}` },
    });
    assert.equal(readOk.status, 200);

    // Write/admin endpoint forbidden for read-only token.
    const writeBlocked = await fetch(`${baseUrl}/api/auth/tokens`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${createdToken.token}`,
      },
      body: JSON.stringify({ name: 'escalate', scopes: ['admin'] }),
    });
    assert.equal(writeBlocked.status, 403);

    // Revoke token -> unauthorized.
    const revTok = await fetch(`${baseUrl}/api/auth/tokens/${createdToken.metadata.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${rotated.accessToken}` },
    });
    assert.equal(revTok.status, 200);
    const afterRevoke = await fetch(`${baseUrl}/api/auth/sessions`, {
      headers: { authorization: `Bearer ${createdToken.token}` },
    });
    assert.equal(afterRevoke.status, 401);

    // TOTP enroll + confirm + login.
    const enroll = await (
      await fetch(`${baseUrl}/api/auth/totp/enroll`, {
        method: 'POST',
        headers: { authorization: `Bearer ${rotated.accessToken}` },
      })
    ).json();
    const step = Math.floor(h.getNow().getTime() / 1000 / 30);
    const totpCode = computeTotpAt(enroll.secret, step);
    const confirm = await fetch(`${baseUrl}/api/auth/totp/confirm`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${rotated.accessToken}`,
      },
      body: JSON.stringify({ code: totpCode }),
    });
    assert.equal(confirm.status, 200);

    const totpLogin = await fetch(`${baseUrl}/api/auth/totp/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: totpCode }),
    });
    assert.equal(totpLogin.status, 200);

    // Logout revokes current session immediately.
    const logout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${rotated.accessToken}` },
    });
    assert.equal(logout.status, 200);
    const afterLogout = await fetch(`${baseUrl}/api/auth/sessions`, {
      headers: { authorization: `Bearer ${rotated.accessToken}` },
    });
    assert.equal(afterLogout.status, 401);
  });
});

test('unauthenticated requests to protected auth endpoints return 401', async () => {
  const h = createInMemoryAuthHarness();
  await withServer(h.app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/auth/tokens`);
    assert.equal(res.status, 401);
  });
});
