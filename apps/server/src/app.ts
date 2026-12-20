import cors from 'cors';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import type { Pool } from 'pg';
import type { EventBus } from './realtime/eventBus.js';
import { createAuthRouter } from './routes/auth.js';
import { createMatchesRouter } from './routes/matches.js';
import type { EmitBallHooks } from './services/ballService.js';

export interface AppDependencies {
  pool: Pool;
  bus: EventBus;
  jwtSecret: string;
  ballHooks?: EmitBallHooks;
  extraRouters?: (app: Express) => void;
}

/** Creates and configures the Express application with security middleware, core routes, and error handling. */
export function createApp(deps: AppDependencies): Express {
  const app = express();
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          connectSrc: ["'self'", 'ws:', 'wss:'],
          imgSrc: ["'self'", 'data:'],
          styleSrc: ["'self'", "'unsafe-inline'"],
        },
      },
    })
  );
  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json({ limit: '256kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/auth', createAuthRouter(deps.pool, deps.jwtSecret));
  app.use('/api/matches', createMatchesRouter(deps.pool, deps.bus, deps.jwtSecret, deps.ballHooks));

  if (deps.extraRouters) {
    deps.extraRouters(app);
  }

  // Centralized Express 4 error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[express error]', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  return app;
}
