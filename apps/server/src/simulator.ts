import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { loadConfig } from './config.js';
import { createPool } from './db/pool.js';
import { runMigrationsAndSeed } from './db/migrate.js';
import type { EventBus } from './realtime/eventBus.js';
import { RedisEventBus } from './realtime/redisEventBus.js';
import { createAIClient, type AIClient } from './services/aiClient.js';
import { emitBall } from './services/ballService.js';
import { scoreCompletedOver } from './services/predictionService.js';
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

/** Emits one simulated delivery for `matchId` and triggers over, commentary, push, and innings hooks. */
export async function tickSimulator(
  pool: Pool,
  bus: EventBus,
  ai?: AIClient,
  matchId = 'demo'
): Promise<void> {
  await emitBall(pool, bus, matchId, undefined, {
    onOverCompleted: (mId, cycle, innings, overNum) =>
      scoreCompletedOver(pool, bus, mId, cycle, innings, overNum),
    onBallCreated: (mId, ball) => {
      void enqueueBallCommentary(pool, bus, mId, ball, ai).catch(console.error);
      void notifyWicketSubscribers(pool, mId, ball).catch(console.error);
    },
    onInningsCompleted: (mId, cycle, innings) => {
      void enqueueInningsSummary(pool, bus, mId, cycle, innings, ai).catch(console.error);
    },
  });
}

async function main() {
  loadOptionalRootEnv();
  const cfg = loadConfig();
  const pool = createPool(cfg.databaseUrl);
  await runMigrationsAndSeed(pool);

  const bus = new RedisEventBus(cfg.redisUrl);
  await bus.ready();
  const ai = createAIClient(cfg);
  configureWebPush({ publicKey: cfg.vapidPublicKey, privateKey: cfg.vapidPrivateKey, subject: cfg.vapidSubject });

  console.log(`[simulator] Starting demo match loop every ${cfg.simIntervalMs}ms`);

  let running = true;
  let inFlight = false;
  const tick = async () => {
    if (!running || inFlight) return;
    inFlight = true;
    try {
      await tickSimulator(pool, bus, ai, 'demo');
    } catch (err) {
      console.error('[simulator] tick error:', err);
    } finally {
      inFlight = false;
    }
  };

  await tick();
  const timer = setInterval(() => void tick(), cfg.simIntervalMs);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    running = false;
    clearInterval(timer);
    await bus.close();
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
