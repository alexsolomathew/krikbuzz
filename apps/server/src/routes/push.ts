import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { optionalAuth } from '../middleware/auth.js';
import { isSafePushEndpoint, savePushSubscription } from '../services/pushService.js';

const subSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
});

/** Creates the Express router exposing the VAPID public key and subscription registration endpoints. */
export function createPushRouter(pool: Pool, publicKey: string, jwtSecret: string): Router {
  const router = Router();

  router.get('/public-key', (_req, res) => {
    res.json({ publicKey });
  });

  router.post(
    '/subscribe',
    optionalAuth(jwtSecret),
    asyncHandler(async (req, res) => {
      const parsed = subSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid push subscription' });
        return;
      }
      if (!isSafePushEndpoint(parsed.data.endpoint)) {
        res.status(400).json({ error: 'Invalid or disallowed push endpoint' });
        return;
      }
      await savePushSubscription(pool, parsed.data, req.user?.id);
      res.status(201).json({ ok: true });
    })
  );

  return router;
}
