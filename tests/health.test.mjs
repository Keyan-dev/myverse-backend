import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { createTransactionSchema } from '@myverse/contracts';
import { createApp } from '../dist/app.js';
import { errorHandler } from '../dist/middleware/errorHandler.js';
import { validateBody } from '../dist/middleware/validate.js';

async function withServer(app, fn) {
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test('GET /health returns ok with Helmet headers and no x-powered-by', async () => {
  const app = createApp({
    nodeEnv: 'test',
    port: 0,
    corsOrigins: [],
    rateLimitWindowMs: 60_000,
    rateLimitMaxRequests: 100,
  });

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.ok(res.headers.get('x-content-type-options'));
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'myverse-backend');
    assert.ok(body.timestamp);
  });
});

test('unknown endpoint returns structured 404 and malformed JSON returns 400', async () => {
  const app = createApp({
    nodeEnv: 'test',
    port: 0,
    corsOrigins: [],
    rateLimitWindowMs: 60_000,
    rateLimitMaxRequests: 100,
  });

  await withServer(app, async (baseUrl) => {
    const missing = await fetch(`${baseUrl}/does-not-exist`);
    assert.equal(missing.status, 404);
    const missingBody = await missing.json();
    assert.equal(missingBody.error.code, 'NOT_FOUND');

    const badJson = await fetch(`${baseUrl}/health`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"broken":',
    });
    assert.equal(badJson.status, 400);
    const badJsonBody = await badJson.json();
    assert.equal(badJsonBody.error.code, 'INVALID_JSON');
  });
});

test('validateBody middleware uses @myverse/contracts Zod schemas cleanly', async () => {
  const app = express();
  app.use(express.json());
  app.post('/echo-tx', validateBody(createTransactionSchema), (req, res) => {
    res.status(200).json(req.body);
  });
  app.use(errorHandler);

  await withServer(app, async (baseUrl) => {
    const bad = await fetch(`${baseUrl}/echo-tx`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'EXPENSE', amountMinor: '0' }),
    });
    assert.equal(bad.status, 400);
    const badBody = await bad.json();
    assert.equal(badBody.error.code, 'VALIDATION_ERROR');
    assert.ok(Array.isArray(badBody.error.details));

    const ok = await fetch(`${baseUrl}/echo-tx`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'EXPENSE', amountMinor: '45000', note: 'Lunch' }),
    });
    assert.equal(ok.status, 200);
    const okBody = await ok.json();
    assert.equal(okBody.currency, 'INR');
    assert.equal(okBody.amountMinor, '45000');
  });
});
