import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Redis } from 'ioredis';
import { loadConfig } from './config.js';
import { createPool } from './db/pool.js';
import { runMigrationsAndSeed } from './db/migrate.js';
import { RedisEventBus } from './realtime/redisEventBus.js';
import { attachWebSocketHub } from './realtime/wsHub.js';
import { createApp } from './app.js';
import { createAIClient } from './services/aiClient.js';
import { createRedisRateLimiter } from './services/rateLimitService.js';
import { createPredictionsRouter } from './routes/predictions.js';
import { scoreCompletedOver } from './services/predictionService.js';
import { createChatRouter } from './routes/chat.js';
import { createAskRouter } from './routes/ask.js';
import { createPushRouter } from './routes/push.js';
import { enqueueBallCommentary, enqueueInningsSummary } from './services/commentaryService.js';
import { configureWebPush, notifyWicketSubscribers } from './services/pushService.js';

/** Loads optional root `.env` values into `process.env` when keys are unset. */
function loadOptionalRootEnv(): void {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../../../.env'),
    path.resolve(here, '../../.env'),
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../../.env'),
  ];
  const envPath = candidates.find((p) => fs.existsSync(p));
  if (!envPath) return;
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

async function main() {
  loadOptionalRootEnv();
  const cfg = loadConfig();
  const pool = createPool(cfg.databaseUrl);
  await runMigrationsAndSeed(pool);

  const bus = new RedisEventBus(cfg.redisUrl);
  await bus.ready();
  const redisClient = new Redis(cfg.redisUrl);
  const rateLimiter = createRedisRateLimiter(redisClient);
  const ai = createAIClient(cfg);
  configureWebPush({ publicKey: cfg.vapidPublicKey, privateKey: cfg.vapidPrivateKey, subject: cfg.vapidSubject });

  const app = createApp({
    pool,
    bus,
    jwtSecret: cfg.jwtSecret,
    ballHooks: {
      onOverCompleted: (matchId, cycle, innings, overNum) =>
        scoreCompletedOver(pool, bus, matchId, cycle, innings, overNum),
      onBallCreated: (matchId, ball) => {
        void enqueueBallCommentary(pool, bus, matchId, ball, ai).catch(console.error);
        void notifyWicketSubscribers(pool, matchId, ball).catch(console.error);
      },
      onInningsCompleted: (matchId, cycle, innings) => {
        void enqueueInningsSummary(pool, bus, matchId, cycle, innings, ai).catch(console.error);
      },
    },
    extraRouters: (expressApp) => {
      expressApp.use('/api/matches', createPredictionsRouter(pool, cfg.jwtSecret));
      expressApp.use(
        '/api/matches',
        createChatRouter(pool, bus, rateLimiter, cfg.jwtSecret, ai, cfg.moderationFailMode)
      );
      expressApp.use('/api/matches', createAskRouter(pool, ai));
      expressApp.use('/api/push', createPushRouter(pool, cfg.vapidPublicKey, cfg.jwtSecret));
    },
  });

  const server = http.createServer(app);
  const hub = attachWebSocketHub(server, pool, bus);

  server.listen(cfg.port, () => {
    console.log(`[${cfg.instanceId}] Krikbuzz server listening on :${cfg.port}`);
  });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    hub.close();
    server.close();
    await bus.close();
    await redisClient.quit();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

const resolvedEntry = typeof process.argv[1] === 'string' ? path.resolve(process.argv[1]) : '';
const resolvedSelf = path.resolve(fileURLToPath(import.meta.url));
const isMain =
  process.platform === 'win32'
    ? resolvedEntry.toLowerCase() === resolvedSelf.toLowerCase()
    : resolvedEntry === resolvedSelf;

if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
