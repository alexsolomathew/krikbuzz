import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import type { EventBus } from './realtime/eventBus.js';
import type { AIClient } from './services/aiClient.js';
import type { EmitBallHooks } from './services/ballService.js';
import { enqueueBallCommentary, enqueueInningsSummary, type CommentaryMode } from './services/commentaryService.js';
import { scoreCompletedOver } from './services/predictionService.js';
import { notifyWicketSubscribers } from './services/pushService.js';

/** Loads optional root `.env` values into `process.env` when keys are unset. */
export function loadOptionalRootEnv(): void {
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

/** Creates shared ball lifecycle hooks for over scoring, commentary, push alerts, and innings summaries. */
export function createBallHooks(
  pool: Pool,
  bus: EventBus,
  ai?: AIClient,
  commentaryMode: CommentaryMode = 'all',
  shouldCallAI?: (matchId: string) => Promise<boolean>
): EmitBallHooks {
  return {
    onOverCompleted: (matchId, cycle, innings, overNum) =>
      scoreCompletedOver(pool, bus, matchId, cycle, innings, overNum),
    onBallCreated: (matchId, ball) => {
      const check = shouldCallAI ? () => shouldCallAI(matchId) : undefined;
      void enqueueBallCommentary(pool, bus, matchId, ball, ai, commentaryMode, check).catch(console.error);
      void notifyWicketSubscribers(pool, matchId, ball).catch(console.error);
    },
    onInningsCompleted: (matchId, cycle, innings) => {
      const check = shouldCallAI ? () => shouldCallAI(matchId) : undefined;
      void enqueueInningsSummary(pool, bus, matchId, cycle, innings, ai, check).catch(console.error);
    },
  };
}

/** Returns true when `importMetaUrl` corresponds to the Node process entrypoint script. */
export function isMainEntrypoint(importMetaUrl: string): boolean {
  const resolvedEntry = typeof process.argv[1] === 'string' ? path.resolve(process.argv[1]) : '';
  const resolvedSelf = path.resolve(fileURLToPath(importMetaUrl));
  return process.platform === 'win32'
    ? resolvedEntry.toLowerCase() === resolvedSelf.toLowerCase()
    : resolvedEntry === resolvedSelf;
}
