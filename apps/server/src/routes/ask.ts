import { Router, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { optionalAuth } from '../middleware/auth.js';
import type { AIClient } from '../services/aiClient.js';
import { answerMatchQuestion } from '../services/askService.js';
import type { RateLimiter } from '../services/rateLimitService.js';

const askSchema = z.object({
  question: z.string().trim().min(2).max(300),
});

const ASK_RATE_LIMIT = 10;
const ASK_RATE_WINDOW_MS = 60_000;
const noopMiddleware: RequestHandler = (_req, _res, next) => next();

/** Creates the `/api/matches` Ask-the-Match grounded stats router. */
export function createAskRouter(
  pool: Pool,
  ai?: AIClient,
  rateLimiter?: RateLimiter,
  jwtSecret?: string
): Router {
  const router = Router();
  const maybeAuth = jwtSecret ? optionalAuth(jwtSecret) : noopMiddleware;

  router.post(
    '/:id/ask',
    maybeAuth,
    asyncHandler(async (req, res) => {
      const parsed = askSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid question payload' });
        return;
      }

      if (rateLimiter) {
        const actor = req.user?.id ?? req.ip ?? 'anon';
        const allowed = await rateLimiter.allow(
          `ratelimit:ask:${req.params.id}:${actor}`,
          ASK_RATE_LIMIT,
          ASK_RATE_WINDOW_MS
        );
        if (!allowed) {
          res.status(429).json({ error: 'Rate limit exceeded for Ask the Match. Please wait a minute.' });
          return;
        }
      }

      const result = await answerMatchQuestion(pool, req.params.id, parsed.data.question, ai);
      res.json(result);
    })
  );

  return router;
}
