import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../dist/app.js';
import { AuthService } from '../dist/auth/service.js';
import { createSigV4S3Presigner, sanitizeFilename } from '../dist/documents/s3.js';
import { DocumentsService } from '../dist/documents/service.js';
import { SafetyService } from '../dist/safety/service.js';

function createDocsHarness() {
  const currentNow = new Date('2027-01-01T12:00:00.000Z');
  const ownerId = randomUUID();
  const docs = [];
  const logs = [];
  let presignPutCalls = 0;

  const repo = {
    createDocument: async (d) => {
      const r = {
        ...d,
        status: 'PENDING_UPLOAD',
        linkedType: d.linkedType ?? null,
        linkedId: d.linkedId ?? null,
        archivedAt: null,
        createdAt: currentNow,
        updatedAt: currentNow,
      };
      docs.push(r);
      return r;
    },
    findDocumentById: async (oId, id) => docs.find((d) => d.ownerId === oId && d.id === id) ?? null,
    updateDocument: async (_oId, id, d) => {
      const doc = docs.find((x) => x.id === id);
      Object.assign(doc, d);
      return doc;
    },
    searchDocuments: async (f) => {
      const term = f.q?.trim().toLowerCase();
      return docs.filter((d) => {
        if (d.ownerId !== f.ownerId || d.status !== 'ACTIVE') return false;
        if (!f.includeArchived && d.archivedAt) return false;
        if (f.category && d.category !== f.category) return false;
        if (f.tag && !d.tags.includes(f.tag)) return false;
        if (term) {
          const hit =
            d.title.toLowerCase().includes(term) ||
            d.category.toLowerCase().includes(term) ||
            d.tags.some((t) => t.toLowerCase().includes(term));
          if (!hit) return false;
        }
        return true;
      });
    },
  };

  const s3Signer = createSigV4S3Presigner({
    region: 'ap-south-1',
    bucket: 'example-private-vault',
    accessKeyId: 'TESTACCESSKEYEXAMPLE',
    secretAccessKey: 'TESTSECRETKEYEXAMPLEVALUE1234567890',
    now: () => currentNow,
  });

  const wrappedS3 = {
    async presignPutObject(input) {
      presignPutCalls += 1;
      return s3Signer.presignPutObject(input);
    },
    presignGetObject: (input) => s3Signer.presignGetObject(input),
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

  const documentsService = new DocumentsService(repo, wrappedS3, safetyService, {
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
    { authService, safetyService, documentsService }
  );

  return { app, docs, logs, getPresignPutCalls: () => presignPutCalls };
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

test('sanitizeFilename strips path traversal characters', () => {
  assert.equal(sanitizeFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFilename('Bike RC (2027).pdf'), 'Bike-RC-2027-.pdf');
});

test('document upload enforces MIME/size guards, transitions PENDING -> ACTIVE, signs private URLs, and searches metadata', async () => {
  const h = createDocsHarness();
  await withServer(h.app, async (baseUrl) => {
    const w = { 'content-type': 'application/json', authorization: 'Bearer write-token' };
    const r = { authorization: 'Bearer read-token' };

    // Disallowed MIME rejected before issuing any presigned URL.
    const badMime = await fetch(`${baseUrl}/api/documents/prepare-upload`, {
      method: 'POST', headers: w,
      body: JSON.stringify({
        title: 'Bad exe',
        filename: 'evil.exe',
        category: 'other',
        mimeType: 'application/x-msdownload',
        sizeBytes: 1024,
      }),
    });
    assert.equal(badMime.status, 400);
    assert.equal(h.getPresignPutCalls(), 0);

    // Oversized file rejected before issuing any presigned URL.
    const big = await fetch(`${baseUrl}/api/documents/prepare-upload`, {
      method: 'POST', headers: w,
      body: JSON.stringify({
        title: 'Huge PDF',
        filename: 'big.pdf',
        category: 'other',
        mimeType: 'application/pdf',
        sizeBytes: 30 * 1024 * 1024,
      }),
    });
    assert.equal(big.status, 400);
    assert.equal(h.getPresignPutCalls(), 0);

    // Read-only token forbidden from preparing upload.
    const ro = await fetch(`${baseUrl}/api/documents/prepare-upload`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer read-token' },
      body: JSON.stringify({
        title: 'Bike RC', filename: 'bike-rc.pdf', category: 'vehicle', mimeType: 'application/pdf', sizeBytes: 2048,
      }),
    });
    assert.equal(ro.status, 403);

    // Valid prepare-upload returns SigV4 URL & keeps PENDING_UPLOAD.
    const prep = await (await fetch(`${baseUrl}/api/documents/prepare-upload`, {
      method: 'POST', headers: w,
      body: JSON.stringify({
        title: 'Bike RC',
        filename: '../bike-rc.pdf',
        category: 'Vehicle',
        tags: ['Bike', 'RC'],
        mimeType: 'application/pdf',
        sizeBytes: 2048,
      }),
    })).json();
    assert.equal(prep.document.status, 'PENDING_UPLOAD');
    assert.ok(prep.upload.url.includes('X-Amz-Algorithm=AWS4-HMAC-SHA256'));
    assert.ok(prep.upload.url.includes('X-Amz-Signature='));
    assert.equal(prep.upload.expiresInSeconds, 300);

    // Download blocked until upload is confirmed.
    const dlBefore = await fetch(`${baseUrl}/api/documents/${prep.document.id}/download-url`, { headers: r });
    assert.equal(dlBefore.status, 409);

    // Confirm upload -> ACTIVE.
    const confirmed = await (await fetch(`${baseUrl}/api/documents/confirm-upload`, {
      method: 'POST', headers: w,
      body: JSON.stringify({ documentId: prep.document.id }),
    })).json();
    assert.equal(confirmed.document.status, 'ACTIVE');

    // Download now returns short-lived presigned GET URL.
    const dl = await (await fetch(`${baseUrl}/api/documents/${prep.document.id}/download-url`, { headers: r })).json();
    assert.ok(dl.url.includes('X-Amz-Signature='));
    assert.ok(dl.url.includes('example-private-vault.s3.ap-south-1.amazonaws.com'));

    // Search by keyword/tag matches.
    const found = await (await fetch(`${baseUrl}/api/documents?q=bike`, { headers: r })).json();
    assert.equal(found.documents.length, 1);
    assert.equal(found.documents[0].title, 'Bike RC');

    // Archive excludes from default search.
    await fetch(`${baseUrl}/api/documents/${prep.document.id}`, { method: 'DELETE', headers: w });
    const afterArchive = await (await fetch(`${baseUrl}/api/documents?q=bike`, { headers: r })).json();
    assert.equal(afterArchive.documents.length, 0);

    assert.ok(h.logs.some((l) => l.entityType === 'DOCUMENT' && l.action === 'ARCHIVE'));
  });
});
