import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyDomainsFast,
  selectToolsForDomains,
  trimConversationHistory,
} from '../dist/ai/domainRouter.js';
import { AiOrchestrator } from '../dist/ai/orchestrator.js';
import { AiRateLimitError } from '../dist/ai/types.js';
import { AiBudgetGuard } from '../dist/ai/usage.js';

function createInMemoryUsageRepo() {
  let row = null;
  return {
    getByDate: async () => row,
    incrementUsage: async (date, usage) => {
      if (!row) {
        row = { date, requests: 1, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens };
      } else {
        row = {
          date,
          requests: row.requests + 1,
          inputTokens: row.inputTokens + usage.inputTokens,
          outputTokens: row.outputTokens + usage.outputTokens,
        };
      }
      return row;
    },
  };
}

function makeTools() {
  return [
    {
      name: 'finance.add_transaction',
      domain: 'finance',
      description: 'Add expense or income',
      inputSchema: { type: 'object' },
      execute: async (args) => ({ saved: true, ...args }),
    },
    {
      name: 'journal.add_entry',
      domain: 'journal',
      description: 'Add diary entry',
      inputSchema: { type: 'object' },
      execute: async (args) => ({ saved: true, ...args }),
    },
    {
      name: 'tasks.add',
      domain: 'tasks',
      description: 'Add task',
      inputSchema: { type: 'object' },
      execute: async () => {
        throw new Error('DB connection lost');
      },
    },
    {
      name: 'insurance.upsert',
      domain: 'insurance',
      description: 'Save policy',
      inputSchema: { type: 'object' },
      execute: async (args) => ({ saved: true, ...args }),
    },
  ];
}

test('stage 1 domain router scopes tools accurately and trims history to max turns', () => {
  assert.deepEqual(classifyDomainsFast('I spent ₹450 on lunch today').includes('finance'), true);
  assert.deepEqual(classifyDomainsFast('My bike insurance expires on 15 March').includes('insurance'), true);
  assert.deepEqual(classifyDomainsFast('Log my diary reflection for today').includes('journal'), true);
  assert.deepEqual(classifyDomainsFast('Delete my old debt record').includes('safety'), true);

  const all = makeTools();
  const scoped = selectToolsForDomains(all, ['finance']);
  assert.deepEqual(scoped.map((t) => t.name), ['finance.add_transaction']);

  const msgs = Array.from({ length: 10 }, (_, i) => ({ role: 'user', content: `m${i}` }));
  const trimmed = trimConversationHistory(msgs, 6);
  assert.equal(trimmed.length, 6);
  assert.equal(trimmed[0].content, 'm4');
  assert.equal(trimmed[5].content, 'm9');
});

test('orchestrator enforces daily token budget cutoff and returns manual fallback', async () => {
  const usageRepo = createInMemoryUsageRepo();
  const budgetGuard = new AiBudgetGuard(usageRepo, {
    dailyRequestLimit: 5,
    dailyTokenLimit: 100,
    defaultTimeZone: 'Asia/Kolkata',
  });

  let llmCalls = 0;
  const provider = {
    name: 'groq',
    modelFast: 'fast-model',
    modelStrong: 'strong-model',
    externalService: true,
    generate: async () => {
      llmCalls += 1;
      return {
        reply: 'Saved ₹450 lunch expense.',
        toolCalls: [{ name: 'finance.add_transaction', args: { amountMinor: '45000' } }],
        usage: { inputTokens: 60, outputTokens: 50 },
        model: 'fast-model',
      };
    },
    summarizeDay: async () => { throw new Error('unused'); },
  };

  const orch = new AiOrchestrator(provider, budgetGuard, makeTools());
  const first = await orch.handleChat('owner-1', [{ role: 'user', content: 'I spent ₹450 on lunch' }]);
  assert.equal(first.manualFallback, false);
  assert.equal(first.externalService, true);
  assert.equal(first.toolResults[0].ok, true);
  assert.equal(llmCalls, 1);

  // Second call exceeds 100 token limit -> blocked before calling LLM.
  const second = await orch.handleChat('owner-1', [{ role: 'user', content: 'I spent ₹100 on tea' }]);
  assert.equal(second.manualFallback, true);
  assert.equal(second.modelUsed, null);
  assert.equal(llmCalls, 1);
});

test('orchestrator reports honest failure on persistence error and falls back cleanly on 429', async () => {
  const usageRepo = createInMemoryUsageRepo();
  const budgetGuard = new AiBudgetGuard(usageRepo, { dailyRequestLimit: 10, dailyTokenLimit: 10000 });

  // Provider swap: local-ollama marks externalService = false
  const localProvider = {
    name: 'local-ollama',
    modelFast: 'llama3.2:3b',
    modelStrong: 'llama3.1:8b',
    externalService: false,
    generate: async () => ({
      reply: 'Task saved!', // intentionally optimistic — orchestrator MUST override on error
      toolCalls: [{ name: 'tasks.add', args: { title: 'Call bank' } }],
      usage: { inputTokens: 10, outputTokens: 10 },
      model: 'llama3.2:3b',
    }),
    summarizeDay: async () => { throw new Error('unused'); },
  };

  const orch = new AiOrchestrator(localProvider, budgetGuard, makeTools());
  const failRes = await orch.handleChat('owner-1', [{ role: 'user', content: 'Add task call bank' }]);
  assert.equal(failRes.externalService, false);
  assert.equal(failRes.toolResults[0].ok, false);
  assert.ok(!failRes.reply.includes('Task saved!'));
  assert.ok(failRes.reply.includes('DB connection lost'));

  // 429 rate-limit fallback
  const rateLimitedProvider = {
    ...localProvider,
    generate: async () => {
      throw new AiRateLimitError();
    },
  };
  const rlOrch = new AiOrchestrator(rateLimitedProvider, budgetGuard, makeTools());
  const rlRes = await rlOrch.handleChat('owner-1', [{ role: 'user', content: 'Add task retry' }]);
  assert.equal(rlRes.manualFallback, true);
});
