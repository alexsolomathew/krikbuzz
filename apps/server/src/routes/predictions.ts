import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { requireAuth } from '../middleware/auth.js';
import { getLeaderboard, placePrediction, PredictionError } from '../services/predictionService.js';

const predictionSchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

/** Creates the `/api/matches` predictions and leaderboard router. */
export function createPredictionsRouter(pool: Pool, jwtSecret: string): Router {
  const router = Router();

  router.post(
    '/:id/predictions',
    requireAuth(jwtSecret),
    asyncHandler(async (req, res) => {
      const parsed = predictionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid prediction payload', details: parsed.error.flatten() });
        return;
      }
      try {
        const prediction = await placePrediction(
          pool,
          req.params.id,
          req.user!.id,
          parsed.data.innings,
          parsed.data.over,
          parsed.data.bucket
        );
        res.status(201).json({ prediction });
      } catch (err) {
        if (err instanceof PredictionError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    })
  );

  router.get(
    '/:id/leaderboard',
    asyncHandler(async (req, res) => {
      let cycleFilter: number | undefined;
      if (req.query.cycle !== undefined) {
        const rawCycle = typeof req.query.cycle === 'string' ? req.query.cycle.trim() : '';
        const cycleParam = rawCycle !== '' ? Number(rawCycle) : NaN;
        if (!Number.isInteger(cycleParam) || cycleParam < 1 || cycleParam > 2_147_483_647) {
          res.status(400).json({ error: 'Invalid cycle query parameter' });
          return;
        }
        cycleFilter = cycleParam;
      }
      const leaderboard = await getLeaderboard(pool, req.params.id, cycleFilter);
      res.json({ leaderboard });
    })
  );

  return router;
}
