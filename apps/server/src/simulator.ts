import { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { createBallHooks, isMainEntrypoint, loadOptionalRootEnv } from './bootstrap.js';
import { loadConfig } from './config.js';
import { runMigrationsAndSeed } from './db/migrate.js';
import { createPool } from './db/pool.js';
import type { EventBus } from './realtime/eventBus.js';
import { RedisEventBus } from './realtime/redisEventBus.js';
import { createAIClient, type AIClient } from './services/aiClient.js';
import { emitBall, type EmitBallHooks } from './services/ballService.js';
import type { CommentaryMode } from './services/commentaryService.js';
import { configureWebPush } from './services/pushService.js';

/** Emits one simulated delivery for `matchId` and triggers over, commentary, push, and innings hooks. */
export async function tickSimulator(
  pool: Pool,
  bus: EventBus,
  ai?: AIClient,
  matchId = 'demo',
  hooks?: EmitBallHooks,
  commentaryMode: CommentaryMode = 'all'
): Promise<void> {
  await emitBall(pool, bus, matchId, undefined, hooks ?? createBallHooks(pool, bus, ai, commentaryMode));
}

async function main() {
  loadOptionalRootEnv();
  const cfg = loadConfig();
  const pool = createPool(cfg.databaseUrl);
  await runMigrationsAndSeed(pool);

  const bus = new RedisEventBus(cfg.redisUrl);
  await bus.ready();
  const redisClient = new Redis(cfg.redisUrl);
  redisClient.on('error', (err) => console.error('[simulator:redis]', err));
  const ai = createAIClient(cfg);
  const hooks = createBallHooks(pool, bus, ai, cfg.aiCommentaryMode, async (matchId) => {
    try {
      return (await redisClient.exists(`match:${matchId}:active_viewer`)) === 1;
    } catch {
      return false;
    }
  });
  configureWebPush({ publicKey: cfg.vapidPublicKey, privateKey: cfg.vapidPrivateKey, subject: cfg.vapidSubject });

  console.log(`[simulator] Starting demo match loop every ${cfg.simIntervalMs}ms (viewer-aware AI enabled)`);

  let running = true;
  let activeTick: Promise<void> | null = null;
  let timer: NodeJS.Timeout | undefined;
  let shuttingDown = false;

  const tick = async () => {
    if (!running || activeTick) return;
    activeTick = (async () => {
      try {
        await tickSimulator(pool, bus, ai, 'demo', hooks, cfg.aiCommentaryMode);
      } catch (err) {
        console.error('[simulator] tick error:', err);
      } finally {
        activeTick = null;
      }
    })();
    await activeTick;
  };

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    running = false;
    if (timer) clearInterval(timer);
    try {
      if (activeTick) {
        await activeTick;
      }
      await bus.close();
      await redisClient.quit().catch(() => {});
      await pool.end();
      process.exit(0);
    } catch (err) {
      console.error('[simulator] shutdown error:', err);
      process.exit(1);
    }
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  await tick();
  if (running) {
    timer = setInterval(() => void tick(), cfg.simIntervalMs);
  }
}

if (isMainEntrypoint(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
