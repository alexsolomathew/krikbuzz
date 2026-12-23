import http from 'node:http';
import { Redis } from 'ioredis';
import { createApp } from './app.js';
import { createBallHooks, isMainEntrypoint, loadOptionalRootEnv } from './bootstrap.js';
import { loadConfig } from './config.js';
import { runMigrationsAndSeed } from './db/migrate.js';
import { createPool } from './db/pool.js';
import { RedisEventBus } from './realtime/redisEventBus.js';
import { attachWebSocketHub } from './realtime/wsHub.js';
import { createAskRouter } from './routes/ask.js';
import { createChatRouter } from './routes/chat.js';
import { createPredictionsRouter } from './routes/predictions.js';
import { createPushRouter } from './routes/push.js';
import { createAIClient } from './services/aiClient.js';
import { configureWebPush } from './services/pushService.js';
import { createRedisRateLimiter } from './services/rateLimitService.js';

async function main() {
  loadOptionalRootEnv();
  const cfg = loadConfig();
  const pool = createPool(cfg.databaseUrl);
  await runMigrationsAndSeed(pool);

  const bus = new RedisEventBus(cfg.redisUrl);
  await bus.ready();
  const redisClient = new Redis(cfg.redisUrl);
  redisClient.on('error', (err) => console.error('[redis]', err));
  const rateLimiter = createRedisRateLimiter(redisClient);
  const ai = createAIClient(cfg);
  configureWebPush({ publicKey: cfg.vapidPublicKey, privateKey: cfg.vapidPrivateKey, subject: cfg.vapidSubject });

  const app = createApp({
    pool,
    bus,
    jwtSecret: cfg.jwtSecret,
    corsOrigins: cfg.corsOrigins,
    cookieSecure: cfg.cookieSecure,
    ballHooks: createBallHooks(pool, bus, ai, cfg.aiCommentaryMode),
    extraRouters: (expressApp) => {
      // Mark demo match active on plain HTTP reads too so HTTP-only evaluators still see live AI commentary
      expressApp.use('/api/matches', (req, _res, next) => {
        if (req.method === 'GET') {
          void redisClient.set('match:demo:active_viewer', '1', 'EX', 180).catch(() => {});
        }
        next();
      });
      expressApp.use('/api/matches', createPredictionsRouter(pool, cfg.jwtSecret));
      expressApp.use(
        '/api/matches',
        createChatRouter(pool, bus, rateLimiter, cfg.jwtSecret, ai, cfg.moderationFailMode)
      );
      expressApp.use('/api/matches', createAskRouter(pool, ai, rateLimiter, cfg.jwtSecret));
      expressApp.use('/api/push', createPushRouter(pool, cfg.vapidPublicKey, cfg.jwtSecret));
    },
  });

  const server = http.createServer(app);
  const hub = attachWebSocketHub(server, pool, bus, (matchId) => {
    void redisClient.set(`match:${matchId}:active_viewer`, '1', 'EX', 90).catch(() => {});
  });

  server.listen(cfg.port, () => {
    console.log(`[${cfg.instanceId}] Krikbuzz server listening on :${cfg.port}`);
  });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await bus.close();
      await redisClient.quit();
      await pool.end();
      process.exit(0);
    } catch (err) {
      console.error('[server] shutdown error:', err);
      process.exit(1);
    }
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

if (isMainEntrypoint(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
