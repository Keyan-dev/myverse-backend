import { isoDateSchema } from '@myverse/contracts';
import { Router } from 'express';
import { z } from 'zod';
import { createRequireAuth, getPrincipal, requireScope } from '../auth/middleware.js';
import type { AuthService } from '../auth/service.js';
import type { JournalService } from '../journal/service.js';
import { validateBody, validateParams } from '../middleware/validate.js';
import type { AiOrchestrator } from './orchestrator.js';
import { summarizeDayWithGrounding } from './tools.js';

const chatRequestSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant', 'tool']),
        content: z.string().trim().min(1).max(4000),
        toolName: z.string().max(100).optional(),
      })
    )
    .min(1)
    .max(50),
  stream: z.boolean().default(false),
});

const summarizeBodySchema = z
  .object({
    forceRegenerate: z.boolean().default(false),
  })
  .default({});

const dateParamSchema = z.object({ date: isoDateSchema });

export function createAiRouters(
  authService: AuthService,
  orchestrator: AiOrchestrator,
  journalService?: JournalService,
  defaultTimeZone = 'Asia/Kolkata'
): { chatRouter: Router; journalSummarizeRouter?: Router } {
  const requireAuth = createRequireAuth(authService);

  const chatRouter = Router();
  chatRouter.use(requireAuth);

  chatRouter.post(
    '/',
    requireScope('write'),
    validateBody(chatRequestSchema),
    async (req, res) => {
      const { messages, stream } = req.body as z.infer<typeof chatRequestSchema>;
      const wantsSse = stream || req.headers.accept?.includes('text/event-stream');
      const result = await orchestrator.handleChat(getPrincipal(res).ownerId, messages);

      if (!wantsSse) {
        res.status(200).json(result);
        return;
      }

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');

      const writeEvent = (event: string, data: unknown) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      writeEvent('meta', {
        routedDomains: result.routedDomains,
        externalService: result.externalService,
        providerName: result.providerName,
        modelUsed: result.modelUsed,
        manualFallback: result.manualFallback,
      });

      for (const toolResult of result.toolResults) {
        writeEvent('tool_result', toolResult);
      }

      // Stream reply text in clean chunks for Client AI SDK consumers.
      const words = result.reply.split(/(\s+)/);
      for (let i = 0; i < words.length; i += 6) {
        writeEvent('delta', { text: words.slice(i, i + 6).join('') });
      }

      writeEvent('done', { reply: result.reply, toolResults: result.toolResults });
      res.end();
    }
  );

  let journalSummarizeRouter: Router | undefined;
  if (journalService) {
    journalSummarizeRouter = Router();
    journalSummarizeRouter.use(requireAuth);
    journalSummarizeRouter.post(
      '/day/:date/summarize',
      requireScope('write'),
      validateParams(dateParamSchema),
      validateBody(summarizeBodySchema),
      async (req, res) => {
        const { date } = res.locals.validatedParams as { date: string };
        const { forceRegenerate } = req.body as z.infer<typeof summarizeBodySchema>;
        const out = await summarizeDayWithGrounding({
          ownerId: getPrincipal(res).ownerId,
          date,
          forceRegenerate,
          journalService,
          orchestrator,
          source: 'AI_AGENT',
          defaultTimeZone,
        });
        res.status(200).json(out);
      }
    );
  }

  return { chatRouter, journalSummarizeRouter };
}
