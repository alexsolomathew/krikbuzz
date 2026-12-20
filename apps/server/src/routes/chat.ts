import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { requireAuth } from '../middleware/auth.js';
import type { EventBus } from '../realtime/eventBus.js';
import type { AIClient } from '../services/aiClient.js';
import { listChatMessages, postChatMessage } from '../services/chatService.js';
import {
  moderateLocalChatText,
  moderateWithLLM,
  type ModerationFailMode,
} from '../services/moderationService.js';
import type { RateLimiter } from '../services/rateLimitService.js';

const chatSchema = z.object({
  text: z.string().trim().min(1).max(300),
});

/** Creates the `/api/matches` fan chat router with moderation and 5/10s sliding-window rate limiting. */
export function createChatRouter(
  pool: Pool,
  bus: EventBus,
  rateLimiter: RateLimiter,
  jwtSecret: string,
  ai?: AIClient,
  moderationFailMode: ModerationFailMode = 'local-fallback'
): Router {
  const router = Router();

  router.get(
    '/:id/chat',
    asyncHandler(async (req, res) => {
      const messages = await listChatMessages(pool, req.params.id, 50);
      res.json({ messages });
    })
  );

  router.post(
    '/:id/chat',
    requireAuth(jwtSecret),
    asyncHandler(async (req, res) => {
      const parsed = chatSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid chat message' });
        return;
      }

      const matchCheck = await pool.query(`SELECT 1 FROM matches WHERE id = $1`, [req.params.id]);
      if (matchCheck.rows.length === 0) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }

      // 1. Free deterministic abuse check first (doesn't consume rate-limit slot)
      const localMod = moderateLocalChatText(parsed.data.text);
      if (!localMod.allowed) {
        res.status(422).json({ error: localMod.reason ?? 'Message blocked by moderation' });
        return;
      }

      // 2. Enforce 5/10s rate limit BEFORE spending LLM moderation quota
      const allowed = await rateLimiter.allow(`ratelimit:chat:${req.params.id}:${req.user!.id}`, 5, 10_000);
      if (!allowed) {
        res.status(429).json({ error: 'Rate limit exceeded: max 5 messages per 10 seconds' });
        return;
      }

      // 3. LLM moderation only for rate-limit-approved messages
      const llmMod = await moderateWithLLM(parsed.data.text, ai, moderationFailMode);
      if (!llmMod.allowed) {
        res.status(llmMod.unavailable ? 503 : 422).json({ error: llmMod.reason ?? 'Message blocked by moderation' });
        return;
      }

      const message = await postChatMessage(pool, bus, req.params.id, req.user!.id, req.user!.name, parsed.data.text);
      res.status(201).json({ message });
    })
  );

  return router;
}
