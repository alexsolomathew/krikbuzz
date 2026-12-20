import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import type { AIClient } from '../services/aiClient.js';
import { answerMatchQuestion } from '../services/askService.js';

const askSchema = z.object({
  question: z.string().trim().min(2).max(300),
});

/** Creates the `/api/matches` Ask-the-Match grounded stats router. */
export function createAskRouter(pool: Pool, ai?: AIClient): Router {
  const router = Router();

  router.post(
    '/:id/ask',
    asyncHandler(async (req, res) => {
      const parsed = askSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid question payload' });
        return;
      }
      const result = await answerMatchQuestion(pool, req.params.id, parsed.data.question, ai);
      res.json(result);
    })
  );

  return router;
}
