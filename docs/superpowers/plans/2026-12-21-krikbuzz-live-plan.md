# Krikbuzz Live Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and deploy Krikbuzz Live—a mobile-first, horizontally scalable real-time cricket match centre with zero-gap WebSocket replay, per-over predictions, AI-moderated chat, grounded AI commentary/Q&A, offline PWA scorecard, wicket Web Push, voice Ask, and k6 stress verification across 24 incremental commits (SRS + Plan + 22 implementation tasks).

**Architecture:** One TypeScript Node backend image (`apps/server`) runs as `api-1` and `api-2` (Express + `ws`) plus a dedicated `simulator` worker (`demo` match on 2.5s cadence), coordinated via PostgreSQL 16 (source of truth) and Redis 7 (Pub/Sub fan-out + sliding-window rate limits) behind Caddy. A React + Vite PWA (`apps/web`) connects via `/api/*` and `/ws?matchId=<id>&since=<seq>`.

**Tech Stack:** TypeScript, Node 22+, Express, `ws`, `pg`, `ioredis`, `jsonwebtoken`, `web-push`, `zod`, Vitest, Supertest, React 19, Vite, `vite-plugin-pwa`, Tailwind CSS v4, Caddy 2, PostgreSQL 16, Redis 7, Grafana k6.

**Spec:** `docs/superpowers/specs/2026-12-21-krikbuzz-live-srs.md`

---

## Global Constraints

- Exact required HTTP routes: `GET /api/health`, `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/matches`, `GET /api/matches/:id/balls?since=<seq>`, `POST /api/matches/:id/predictions`, `GET /api/matches/:id/leaderboard`, `POST /api/matches/:id/chat`, `POST /api/matches/:id/ask`, `POST /api/matches/:id/simulate` (admin only).
- Exact WebSocket route: `/ws?matchId=<id>&since=<seq>`; every ball payload has `"type": "ball"` and monotonically increasing integer `"seq"`.
- `demo` match ID must be `"demo"`, always live, emitting >= 1 ball every 3 seconds (we use 2.5s), looping forever without resetting `seq`.
- Roles `'fan'` and `'admin'` enforced server-side (`401` unauthenticated, `403` wrong role).
- Prediction buckets strictly `'0-5'`, `'6-10'`, `'11+'`; locked once over starts (`409`); one per fan per over (`409`); scored `10` exact, `3` adjacent, `0` otherwise.
- Chat rate limit: 5 messages per 10 seconds (`429`); AI moderation blocks abuse (`422`).
- AI commentary must never block live ball delivery; "Ask the match" must use only verified DB data and refuse out-of-scope questions.
- No secrets committed to Git; all credentials via environment variables.

---

## File Structure

### Root & Infrastructure
- `package.json` — npm workspaces (`apps/server`, `apps/web`) and shared scripts
- `.env.example` — documented env vars (`DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `GEMINI_API_KEY`, `VAPID_*`)
- `.gitignore` — ignore `node_modules`, `dist`, `.env`, coverage
- `docker-compose.yml` — local & production stack (`postgres`, `redis`, `api-1`, `api-2`, `simulator`, `caddy`)
- `infra/Caddyfile` — static PWA serving + round-robin proxy `/api/*` & `/ws` to `api-1` and `api-2`
- `apps/server/Dockerfile` — multi-stage Node build

### Backend (`apps/server/`)
- `apps/server/package.json`, `apps/server/tsconfig.json`, `apps/server/vitest.config.ts`
- `apps/server/src/config.ts` — env loader & validation
- `apps/server/src/db/pool.ts` — PostgreSQL pool & query helpers
- `apps/server/src/db/migrations/001_init.sql` — full relational schema & constraints
- `apps/server/src/db/migrate.ts` — SQL migration runner + idempotent seed (`demo` match, admin, fan)
- `apps/server/src/services/authService.ts` — `scrypt` hashing, JWT sign/verify
- `apps/server/src/middleware/auth.ts` — `requireAuth`, `optionalAuth`, `requireRole`
- `apps/server/src/routes/auth.ts` — `/api/auth/signup`, `/api/auth/login`
- `apps/server/src/domain/cricketEngine.ts` — pure cricket state machine, scorecard calculator, cycle rollover
- `apps/server/src/services/ballService.ts` — atomic ball insertion (`SELECT ... FOR UPDATE`), `getBallsSince`, prediction trigger
- `apps/server/src/routes/matches.ts` — `GET /api/matches`, `GET /api/matches/:id/balls`, `POST /api/matches/:id/simulate`
- `apps/server/src/realtime/eventBus.ts` — `EventBus` interface + in-memory + Redis Pub/Sub implementation
- `apps/server/src/realtime/wsHub.ts` — `/ws` server with buffer-then-flush zero-gap replay + 25s ping heartbeat
- `apps/server/src/services/predictionService.ts` — over-lock check, prediction insert, over-end scoring, leaderboard query
- `apps/server/src/routes/predictions.ts` — `POST /api/matches/:id/predictions`, `GET /api/matches/:id/leaderboard`
- `apps/server/src/services/rateLimitService.ts` — Redis sliding-window `5/10s` check (with in-memory fallback for unit tests)
- `apps/server/src/services/aiClient.ts` — Gemini REST client + OpenAI-compatible fallback
- `apps/server/src/services/moderationService.ts` — local filter + LLM moderation (`422`)
- `apps/server/src/services/chatService.ts` — chat persistence + broadcast
- `apps/server/src/routes/chat.ts` — `GET/POST /api/matches/:id/chat`
- `apps/server/src/services/commentaryService.ts` — async non-blocking ball commentary + innings summary (G2)
- `apps/server/src/services/askService.ts` — verified `MatchSnapshot` builder + grounded Q&A (`POST /api/matches/:id/ask`)
- `apps/server/src/services/pushService.ts` — VAPID Web Push subscription store & wicket notification sender
- `apps/server/src/routes/push.ts` — `GET /api/push/public-key`, `POST /api/push/subscribe`
- `apps/server/src/app.ts` — Express app wiring
- `apps/server/src/server.ts` — HTTP + WS server entrypoint
- `apps/server/src/simulator.ts` — 2.5s `demo` match simulator entrypoint

### Frontend (`apps/web/`)
- `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/vite.config.ts`, `apps/web/index.html`
- `apps/web/src/types.ts` — shared client DTOs
- `apps/web/src/api/client.ts` — typed fetch wrapper with Bearer token + offline cache helpers
- `apps/web/src/hooks/useMatchSocket.ts` — WS connection with `lastSeq` tracking & exponential backoff reconnect
- `apps/web/src/components/AuthModal.tsx` — Signup / Login / Demo quick-login
- `apps/web/src/components/ScoreboardHeader.tsx` — sticky header, `aria-live="polite"`, recent-balls strip
- `apps/web/src/components/LiveFeedTab.tsx` — ball-by-ball feed + innings summary banner
- `apps/web/src/components/ScorecardTab.tsx` — batting & bowling tables + offline cached badge
- `apps/web/src/components/PredictionsTab.tsx` — over prediction form + live leaderboard
- `apps/web/src/components/ChatTab.tsx` — live chat + `422`/`429` inline feedback
- `apps/web/src/components/AskTab.tsx` — grounded Q&A + Voice Web Speech API button
- `apps/web/src/App.tsx` — responsive layout + accessible keyboard tabs (`ArrowLeft`/`ArrowRight`)
- `apps/web/src/sw.ts` — custom Service Worker for offline shell & Web Push `push` / `notificationclick`

### Load Tests & Docs
- `tests/k6/ws-50-sla.js` — 50-client `<1s` fan-out & reconnect replay SLA check
- `tests/k6/stress-scale.js` — 100→1000 VU ramp stress test
- `README.md`, `ARCHITECTURE.md`

---

## Tasks

### Task 1: Workspace Scaffolding, Docker Compose & Test Harness

**Files:**
- Create: `package.json`, `.gitignore`, `.env.example`, `docker-compose.yml`
- Create: `apps/server/package.json`, `apps/server/tsconfig.json`, `apps/server/vitest.config.ts`, `apps/server/src/config.ts`
- Test: `apps/server/test/config.test.ts`

**Interfaces:**
- Produces: `loadConfig(): AppConfig` in `apps/server/src/config.ts` returning `{ port, databaseUrl, redisUrl, jwtSecret, geminiApiKey, llmFallbackUrl, llmFallbackKey, vapidPublicKey, vapidPrivateKey, vapidSubject, simIntervalMs, instanceId }`.

- [ ] **Step 1: Write the failing config test**

Create `apps/server/test/config.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('loads defaults and parses numeric ports', () => {
    const cfg = loadConfig({
      PORT: '4100',
      DATABASE_URL: 'postgres://user:pass@localhost:5432/krikbuzz',
      REDIS_URL: 'redis://localhost:6379',
      JWT_SECRET: 'test-secret-key-at-least-16',
    });
    expect(cfg.port).toBe(4100);
    expect(cfg.simIntervalMs).toBe(2500);
    expect(cfg.databaseUrl).toContain('krikbuzz');
  });

  it('throws if JWT_SECRET is missing in production', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://user:pass@localhost:5432/krikbuzz',
        REDIS_URL: 'redis://localhost:6379',
      })
    ).toThrow(/JWT_SECRET/);
  });

  it('rejects dev-default JWT_SECRET and weak seed passwords in production', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://user:pass@localhost:5432/krikbuzz',
        REDIS_URL: 'redis://localhost:6379',
        JWT_SECRET: 'dev-only-jwt-secret-key',
      })
    ).toThrow(/JWT_SECRET/);

    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        PORT: '4000',
        SIM_INTERVAL_MS: '5000',
        DATABASE_URL: 'postgres://user:pass@localhost:5432/krikbuzz',
        REDIS_URL: 'redis://localhost:6379',
        JWT_SECRET: 'a-very-long-production-jwt-secret-32chars',
        SEED_ADMIN_PASSWORD: 'StrongAdminPassword!123',
        SEED_FAN_PASSWORD: 'StrongFanPassword!123',
      })
    ).toThrow(/SIM_INTERVAL_MS/);
  });
});
```

- [ ] **Step 2: Create workspace files, Docker Compose, and `apps/server/package.json`**

Create root `package.json`:
```json
{
  "name": "krikbuzz-live",
  "private": true,
  "workspaces": ["apps/server", "apps/web"],
  "scripts": {
    "dev:server": "npm --workspace=apps/server run dev",
    "dev:sim": "npm --workspace=apps/server run dev:sim",
    "dev:web": "npm --workspace=apps/web run dev",
    "test": "npm --workspace=apps/server run test",
    "build": "npm --workspace=apps/server run build && npm --workspace=apps/web run build"
  }
}
```

Create `.gitignore`:
```gitignore
node_modules/
dist/
.env
*.log
coverage/
```

Create `.env.example`:
```env
NODE_ENV=development
PORT=4000
DATABASE_URL=postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz
REDIS_URL=redis://localhost:6379
JWT_SECRET=change-me-to-a-long-random-secret
GEMINI_API_KEY=
LLM_FALLBACK_URL=
LLM_FALLBACK_KEY=
LLM_FALLBACK_MODEL=llama-3.1-8b-instant
SIM_INTERVAL_MS=2500
SEED_ADMIN_PASSWORD=change-me-admin-12chars
SEED_FAN_PASSWORD=change-me-fan-12chars
MODERATION_FAIL_MODE=local-fallback
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=mailto:admin@krikbuzz.local
```

Create `docker-compose.yml` (initial dev dependencies `postgres` + `redis`):
```yaml
services:
  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: krikbuzz
      POSTGRES_PASSWORD: krikbuzz
      POSTGRES_DB: krikbuzz
    ports:
      - "5432:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U krikbuzz -d krikbuzz"]
      interval: 5s
      timeout: 3s
      retries: 10

  redis:
    image: redis:7-alpine
    ports:
      - "6379:6379"
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 10

volumes:
  pgdata:
```

Create `apps/server/package.json`:
```json
{
  "name": "@krikbuzz/server",
  "version": "1.0.0",
  "type": "module",
  "scripts": {
    "dev": "tsx watch src/server.ts",
    "dev:sim": "tsx watch src/simulator.ts",
    "build": "tsc -p tsconfig.json",
    "start": "node dist/server.js",
    "start:sim": "node dist/simulator.js",
    "test": "vitest run"
  },
  "dependencies": {
    "cors": "^2.8.5",
    "express": "^4.21.2",
    "helmet": "^8.0.0",
    "ioredis": "^5.4.2",
    "jsonwebtoken": "^9.0.2",
    "pg": "^8.13.1",
    "web-push": "^3.6.7",
    "ws": "^8.18.0",
    "zod": "^3.24.1"
  },
  "devDependencies": {
    "@types/cors": "^2.8.17",
    "@types/express": "^4.17.21",
    "@types/jsonwebtoken": "^9.0.7",
    "@types/node": "^22.10.2",
    "@types/pg": "^8.11.10",
    "@types/supertest": "^6.0.2",
    "@types/web-push": "^3.6.4",
    "@types/ws": "^8.5.13",
    "supertest": "^7.0.0",
    "tsx": "^4.19.2",
    "typescript": "^5.7.2",
    "vitest": "^2.1.8"
  }
}
```

Create `apps/server/tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "outDir": "dist",
    "rootDir": "src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true
  },
  "include": ["src/**/*"]
}
```

Create `apps/server/vitest.config.ts`:
```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    testTimeout: 15000,
  },
});
```

- [ ] **Step 3: Install dependencies and verify test fails before implementing `config.ts`**

Run: `npm install && npm --workspace=apps/server run test -- test/config.test.ts`
Expected: FAIL with cannot find module `../src/config.js`

- [ ] **Step 4: Implement `apps/server/src/config.ts`**

```ts
import { z } from 'zod';

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  seedAdminPassword: string;
  seedFanPassword: string;
  moderationFailMode: 'local-fallback' | 'strict';
  geminiApiKey: string;
  llmFallbackUrl: string;
  llmFallbackKey: string;
  llmFallbackModel: string;
  simIntervalMs: number;
  instanceId: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
}

const DISALLOWED_PROD_SECRETS = new Set([
  'dev-only-jwt-secret-key',
  'change-me-to-a-long-random-secret',
  'AdminPass123!',
  'FanPass123!',
]);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z
    .string()
    .url()
    .refine((u) => u.startsWith('postgres://') || u.startsWith('postgresql://'), 'Must be postgres URL')
    .default('postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz'),
  REDIS_URL: z
    .string()
    .url()
    .refine((u) => u.startsWith('redis://') || u.startsWith('rediss://'), 'Must be redis URL')
    .default('redis://localhost:6379'),
  JWT_SECRET: z.string().optional(),
  SEED_ADMIN_PASSWORD: z.string().optional(),
  SEED_FAN_PASSWORD: z.string().optional(),
  MODERATION_FAIL_MODE: z.enum(['local-fallback', 'strict']).default('local-fallback'),
  GEMINI_API_KEY: z.string().default(''),
  LLM_FALLBACK_URL: z.string().default(''),
  LLM_FALLBACK_KEY: z.string().default(''),
  LLM_FALLBACK_MODEL: z.string().default('llama-3.1-8b-instant'),
  SIM_INTERVAL_MS: z.coerce.number().int().min(500).max(3000).default(2500),
  INSTANCE_ID: z.string().optional(),
  HOSTNAME: z.string().optional(),
  VAPID_PUBLIC_KEY: z.string().default(''),
  VAPID_PRIVATE_KEY: z.string().default(''),
  VAPID_SUBJECT: z.string().default('mailto:admin@krikbuzz.local'),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env);
  const isProd = parsed.NODE_ENV === 'production';

  const jwtSecret = parsed.JWT_SECRET ?? (isProd ? '' : 'dev-only-jwt-secret-key');
  if (isProd && (jwtSecret.length < 32 || DISALLOWED_PROD_SECRETS.has(jwtSecret))) {
    throw new Error('JWT_SECRET must be explicitly set to a strong >=32 char secret in production');
  }

  const seedAdminPassword = parsed.SEED_ADMIN_PASSWORD ?? (isProd ? '' : 'AdminPass123!');
  const seedFanPassword = parsed.SEED_FAN_PASSWORD ?? (isProd ? '' : 'FanPass123!');
  if (isProd) {
    if (seedAdminPassword.length < 12 || DISALLOWED_PROD_SECRETS.has(seedAdminPassword)) {
      throw new Error('SEED_ADMIN_PASSWORD must be explicitly set (>=12 chars) in production');
    }
    if (seedFanPassword.length < 12 || DISALLOWED_PROD_SECRETS.has(seedFanPassword)) {
      throw new Error('SEED_FAN_PASSWORD must be explicitly set (>=12 chars) in production');
    }
  }

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    jwtSecret,
    seedAdminPassword,
    seedFanPassword,
    moderationFailMode: parsed.MODERATION_FAIL_MODE,
    geminiApiKey: parsed.GEMINI_API_KEY,
    llmFallbackUrl: parsed.LLM_FALLBACK_URL,
    llmFallbackKey: parsed.LLM_FALLBACK_KEY,
    llmFallbackModel: parsed.LLM_FALLBACK_MODEL,
    simIntervalMs: parsed.SIM_INTERVAL_MS,
    instanceId: parsed.INSTANCE_ID ?? parsed.HOSTNAME ?? `api-${process.pid}`,
    vapidPublicKey: parsed.VAPID_PUBLIC_KEY,
    vapidPrivateKey: parsed.VAPID_PRIVATE_KEY,
    vapidSubject: parsed.VAPID_SUBJECT,
  };
}
```

- [ ] **Step 5: Run test to verify pass and commit**

Run: `npm --workspace=apps/server run test -- test/config.test.ts`
Expected: PASS (2 tests)

```bash
git add package.json .gitignore .env.example docker-compose.yml apps/server/
git commit -m "chore: initialize workspace, TypeScript config, Docker Compose, and config loader"
```

---

### Task 2: PostgreSQL Schema, Migration Runner & Idempotent Seed

**Files:**
- Create: `apps/server/src/db/pool.ts`
- Create: `apps/server/src/db/migrations/001_init.sql`
- Create: `apps/server/src/db/migrate.ts`
- Test: `apps/server/test/migrate.test.ts`

**Interfaces:**
- Consumes: `AppConfig` (`databaseUrl`)
- Produces:
  - `createPool(databaseUrl: string): pg.Pool`
  - `runMigrationsAndSeed(pool: pg.Pool): Promise<void>`

- [ ] **Step 1: Write the failing DB migration & seed test**

Create `apps/server/test/migrate.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';

describe('runMigrationsAndSeed', () => {
  const pool = createPool(dbUrl);

  afterAll(async () => {
    await pool.end();
  });

  it('creates schema and seeds demo match, admin, and fan idempotently', async () => {
    await runMigrationsAndSeed(pool);
    await runMigrationsAndSeed(pool);

    const matchRes = await pool.query(`SELECT id, status, overs_limit FROM matches WHERE id = 'demo'`);
    expect(matchRes.rows).toHaveLength(1);
    expect(matchRes.rows[0].status).toBe('live');

    const usersRes = await pool.query(`SELECT email, role FROM users ORDER BY email`);
    const emails = usersRes.rows.map((r) => `${r.email}:${r.role}`);
    expect(emails).toContain('admin@krikbuzz.local:admin');
    expect(emails).toContain('fan@krikbuzz.local:fan');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --workspace=apps/server run test -- test/migrate.test.ts`
Expected: FAIL (modules `pool.js` and `migrate.js` not found)

- [ ] **Step 3: Create `001_init.sql`, `pool.ts`, and `migrate.ts`**

Create `apps/server/src/db/pool.ts`:
```ts
import { Pool } from 'pg';

export function createPool(connectionString: string): Pool {
  return new Pool({
    connectionString,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}
```

Create `apps/server/src/db/migrations/001_init.sql`:
```sql
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('fan', 'admin')) DEFAULT 'fan',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  team_a TEXT NOT NULL,
  team_b TEXT NOT NULL,
  overs_limit INT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('live', 'completed')) DEFAULT 'live',
  current_cycle INT NOT NULL DEFAULT 1,
  current_innings INT NOT NULL DEFAULT 1,
  target_runs INT NULL,
  next_seq INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS balls (
  id BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle INT NOT NULL,
  seq INT NOT NULL,
  innings INT NOT NULL CHECK (innings IN (1, 2)),
  over_num INT NOT NULL,
  ball_in_over INT NOT NULL,
  is_legal BOOLEAN NOT NULL,
  runs_bat INT NOT NULL,
  extras INT NOT NULL,
  extra_type TEXT NOT NULL CHECK (extra_type IN ('none', 'wide', 'noball', 'bye', 'legbye')),
  total_runs INT NOT NULL,
  is_wicket BOOLEAN NOT NULL DEFAULT false,
  wicket_kind TEXT NULL,
  dismissed_player TEXT NULL,
  striker TEXT NOT NULL,
  non_striker TEXT NOT NULL,
  bowler TEXT NOT NULL,
  commentary TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (match_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_balls_match_cycle_seq
  ON balls (match_id, cycle, innings, over_num, seq);

CREATE TABLE IF NOT EXISTS predictions (
  id UUID PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle INT NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  innings INT NOT NULL CHECK (innings IN (1, 2)),
  over_num INT NOT NULL,
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points_awarded INT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (match_id, cycle, user_id, innings, over_num)
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chat_match_created
  ON chat_messages (match_id, created_at DESC);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id UUID PRIMARY KEY,
  user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  endpoint TEXT UNIQUE NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

Create `apps/server/src/db/migrate.ts`:
```ts
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function hashSeedPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export async function runMigrationsAndSeed(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    // Serialize concurrent container startups (api-1, api-2, simulator)
    await client.query('SELECT pg_advisory_lock(88421)');
    const sqlPath = path.join(__dirname, 'migrations', '001_init.sql');
    const sql = await fs.readFile(sqlPath, 'utf8');
    await client.query(sql);

    await client.query(
      `INSERT INTO matches (id, title, team_a, team_b, overs_limit, status)
       VALUES ('demo', 'India vs Australia · T5 Blitz', 'IND', 'AUS', 5, 'live')
       ON CONFLICT (id) DO NOTHING`
    );

    const isProd = process.env.NODE_ENV === 'production';
    const adminPw = process.env.SEED_ADMIN_PASSWORD ?? (isProd ? '' : 'AdminPass123!');
    const fanPw = process.env.SEED_FAN_PASSWORD ?? (isProd ? '' : 'FanPass123!');
    if (isProd && (!adminPw || !fanPw || adminPw === 'AdminPass123!' || fanPw === 'FanPass123!')) {
      throw new Error('Explicit secure SEED_ADMIN_PASSWORD and SEED_FAN_PASSWORD are required in production');
    }

    const adminHash = hashSeedPassword(adminPw);
    const fanHash = hashSeedPassword(fanPw);

    await client.query(
      `INSERT INTO users (id, email, password_hash, name, role)
       VALUES ($1, 'admin@krikbuzz.local', $2, 'Match Admin', 'admin')
       ON CONFLICT (email) DO NOTHING`,
      [crypto.randomUUID(), adminHash]
    );

    await client.query(
      `INSERT INTO users (id, email, password_hash, name, role)
       VALUES ($1, 'fan@krikbuzz.local', $2, 'Demo Fan', 'fan')
       ON CONFLICT (email) DO NOTHING`,
      [crypto.randomUUID(), fanHash]
    );
  } finally {
    await client.query('SELECT pg_advisory_unlock(88421)').catch(() => {});
    client.release();
  }
}
```

- [ ] **Step 4: Start Postgres via Docker Compose, run test, and commit**

Run: `docker compose up -d postgres redis && npm --workspace=apps/server run test -- test/migrate.test.ts`
Expected: PASS

```bash
git add apps/server/src/db/ apps/server/test/migrate.test.ts
git commit -m "db: add PostgreSQL schema migrations and idempotent seed"
```

---

### Task 3: Auth Service, JWT Middleware, and Signup/Login Routes

**Files:**
- Create: `apps/server/src/middleware/asyncHandler.ts`
- Create: `apps/server/src/services/authService.ts`
- Create: `apps/server/src/middleware/auth.ts`
- Create: `apps/server/src/routes/auth.ts`
- Test: `apps/server/test/auth.test.ts`

**Interfaces:**
- Consumes: `Pool`, `AppConfig.jwtSecret`
- Produces:
  - `asyncHandler(fn: RequestHandler): RequestHandler`
  - `hashPassword(pw: string): Promise<string>`
  - `verifyPassword(pw: string, stored: string): Promise<boolean>`
  - `signToken(user: AuthUser, secret: string): string`
  - `verifyToken(token: string, secret: string): AuthUser`
  - `requireAuth(secret: string): RequestHandler`, `optionalAuth(secret: string): RequestHandler`, `requireRole(role: 'admin' | 'fan'): RequestHandler`
  - `createAuthRouter(pool: Pool, jwtSecret: string): Router`

- [ ] **Step 1: Write the failing auth unit & route tests**

Create `apps/server/test/auth.test.ts`:
```ts
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { createAuthRouter } from '../src/routes/auth.js';
import { requireAuth, requireRole } from '../src/middleware/auth.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';
const SECRET = 'test-secret-123456';

describe('Auth routes and RBAC', () => {
  const pool = createPool(dbUrl);
  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRouter(pool, SECRET));
  app.get('/api/admin-check', requireAuth(SECRET), requireRole('admin'), (_req, res) => {
    res.json({ ok: true });
  });

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM users WHERE email LIKE 'test-%@example.com'`);
    await pool.end();
  });

  it('signs up a fan (ignoring elevated role in body), logs in, and enforces admin role', async () => {
    const email = `test-${Date.now()}@example.com`;
    const signup = await request(app)
      .post('/api/auth/signup')
      .send({ email, password: 'Password123!', name: 'Virat Fan', role: 'admin' });

    expect(signup.status).toBe(201);
    expect(signup.body.token).toBeTypeOf('string');
    expect(signup.body.user.role).toBe('fan');

    const login = await request(app)
      .post('/api/auth/login')
      .send({ email, password: 'Password123!' });
    expect(login.status).toBe(200);
    expect(login.body.token).toBeTypeOf('string');

    const unauth = await request(app).get('/api/admin-check');
    expect(unauth.status).toBe(401);

    const forbidden = await request(app)
      .get('/api/admin-check')
      .set('Authorization', `Bearer ${login.body.token}`);
    expect(forbidden.status).toBe(403);
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `npm --workspace=apps/server run test -- test/auth.test.ts`
Expected: FAIL (modules not found)

- [ ] **Step 3: Implement `authService.ts`, `middleware/auth.ts`, and `routes/auth.ts`**

Create `apps/server/src/services/authService.ts`:
```ts
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

export type UserRole = 'fan' | 'admin';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) return reject(err);
      resolve(`${salt}:${derivedKey.toString('hex')}`);
    });
  });
}

export function verifyPassword(password: string, stored: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const [salt, keyHex] = stored.split(':');
    if (!salt || !keyHex) return resolve(false);
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) return reject(err);
      const keyBuf = Buffer.from(keyHex, 'hex');
      if (keyBuf.length !== derivedKey.length) return resolve(false);
      resolve(crypto.timingSafeEqual(keyBuf, derivedKey));
    });
  });
}

export function signToken(user: AuthUser, secret: string): string {
  return jwt.sign(
    { sub: user.id, email: user.email, name: user.name, role: user.role },
    secret,
    { expiresIn: '7d' }
  );
}

export function verifyToken(token: string, secret: string): AuthUser {
  const payload = jwt.verify(token, secret) as jwt.JwtPayload;
  return {
    id: String(payload.sub),
    email: String(payload.email),
    name: String(payload.name),
    role: payload.role === 'admin' ? 'admin' : 'fan',
  };
}
```

Create `apps/server/src/middleware/asyncHandler.ts`:
```ts
import type { NextFunction, Request, RequestHandler, Response } from 'express';

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void> | void
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
```

Create `apps/server/src/middleware/auth.ts`:
```ts
import type { RequestHandler } from 'express';
import { verifyToken, type AuthUser, type UserRole } from '../services/authService.js';

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

function extractToken(req: { headers: { authorization?: string; cookie?: string } }): string | null {
  const header = req.headers.authorization;
  if (header) {
    const [scheme, token] = header.split(' ');
    if (scheme === 'Bearer' && token) return token;
  }
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    for (const part of cookieHeader.split(';')) {
      const [k, ...rest] = part.trim().split('=');
      if (k === 'kb_token') {
        const val = decodeURIComponent(rest.join('='));
        if (val) return val;
      }
    }
  }
  return null;
}

export function requireAuth(jwtSecret: string): RequestHandler {
  return (req, res, next) => {
    const token = extractToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    try {
      req.user = verifyToken(token, jwtSecret);
      next();
    } catch {
      res.status(401).json({ error: 'Invalid or expired token' });
    }
  };
}

export function optionalAuth(jwtSecret: string): RequestHandler {
  return (req, _res, next) => {
    const token = extractToken(req);
    if (token) {
      try {
        req.user = verifyToken(token, jwtSecret);
      } catch {
        // Ignore invalid optional token
      }
    }
    next();
  };
}

export function requireRole(role: UserRole): RequestHandler {
  return (req, res, next) => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (req.user.role !== role) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    next();
  };
}
```

Create `apps/server/src/routes/auth.ts`:
```ts
import crypto from 'node:crypto';
import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { requireAuth } from '../middleware/auth.js';
import { hashPassword, signToken, verifyPassword, type AuthUser } from '../services/authService.js';

const signupSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(6).max(128),
  name: z.string().trim().min(1).max(80),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

function setAuthCookie(res: import('express').Response, token: string) {
  res.cookie('kb_token', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

export function createAuthRouter(pool: Pool, jwtSecret: string): Router {
  const router = Router();

  router.post(
    '/signup',
    asyncHandler(async (req, res) => {
      const parsed = signupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid signup payload', details: parsed.error.flatten() });
        return;
      }
      const email = parsed.data.email.toLowerCase();
      const id = crypto.randomUUID();
      const passwordHash = await hashPassword(parsed.data.password);

      try {
        await pool.query(
          `INSERT INTO users (id, email, password_hash, name, role) VALUES ($1, $2, $3, $4, 'fan')`,
          [id, email, passwordHash, parsed.data.name]
        );
        const user: AuthUser = { id, email, name: parsed.data.name, role: 'fan' };
        const token = signToken(user, jwtSecret);
        setAuthCookie(res, token);
        res.status(201).json({ token, user });
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code;
        if (code === '23505') {
          res.status(409).json({ error: 'Email already registered' });
          return;
        }
        throw err;
      }
    })
  );

  router.post(
    '/login',
    asyncHandler(async (req, res) => {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid login payload' });
        return;
      }
      const email = parsed.data.email.toLowerCase();
      const result = await pool.query(
        `SELECT id, email, password_hash, name, role FROM users WHERE email = $1`,
        [email]
      );
      const row = result.rows[0];
      if (!row || !(await verifyPassword(parsed.data.password, row.password_hash))) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }
      const user: AuthUser = { id: row.id, email: row.email, name: row.name, role: row.role };
      const token = signToken(user, jwtSecret);
      setAuthCookie(res, token);
      res.json({ token, user });
    })
  );

  router.post(
    '/demo-fan',
    asyncHandler(async (_req, res) => {
      const result = await pool.query(
        `SELECT id, email, name, role FROM users WHERE email = 'fan@krikbuzz.local' LIMIT 1`
      );
      const row = result.rows[0];
      if (!row) {
        res.status(404).json({ error: 'Demo fan account unavailable' });
        return;
      }
      const user: AuthUser = { id: row.id, email: row.email, name: row.name, role: row.role };
      const token = signToken(user, jwtSecret);
      setAuthCookie(res, token);
      res.json({ token, user });
    })
  );

  router.post('/logout', (_req, res) => {
    res.clearCookie('kb_token', { path: '/' });
    res.json({ ok: true });
  });

  router.get('/me', requireAuth(jwtSecret), (req, res) => {
    res.json({ user: req.user });
  });

  return router;
}
```

- [ ] **Step 4: Run test and commit**

Run: `npm --workspace=apps/server run test -- test/auth.test.ts`
Expected: PASS

```bash
git add apps/server/src/services/authService.ts apps/server/src/middleware/asyncHandler.ts apps/server/src/middleware/auth.ts apps/server/src/routes/auth.ts apps/server/test/auth.test.ts
git commit -m "feat(auth): implement signup, login, JWT Bearer middleware, and role guards"
```

---

### Task 4: Pure Cricket Scoring State Machine

**Files:**
- Create: `apps/server/src/domain/cricketEngine.ts`
- Test: `apps/server/test/cricketEngine.test.ts`

**Interfaces:**
- Produces:
  - `BallRow` type, `InningsSummary` type, `MatchScorecard` type, `NextDeliveryPlan` type
  - `computeScorecard(balls: BallRow[], oversLimit: number, currentInnings: number, targetRuns: number | null): MatchScorecard`
  - `planNextDelivery(ballsInCurrentCycle: BallRow[], match: { oversLimit: number; currentInnings: number; targetRuns: number | null; teamA: string; teamB: string }, override?: DeliveryOverride): NextDeliveryPlan`

- [ ] **Step 1: Write failing cricket math unit tests**

Create `apps/server/test/cricketEngine.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { computeScorecard, planNextDelivery, type BallRow } from '../src/domain/cricketEngine.js';

function makeBall(partial: Partial<BallRow>): BallRow {
  return {
    seq: 1,
    cycle: 1,
    innings: 1,
    over_num: 1,
    ball_in_over: 1,
    is_legal: true,
    runs_bat: 0,
    extras: 0,
    extra_type: 'none',
    total_runs: 0,
    is_wicket: false,
    wicket_kind: null,
    dismissed_player: null,
    striker: 'R. Sharma',
    non_striker: 'Y. Jaiswal',
    bowler: 'M. Starc',
    commentary: null,
    ...partial,
  };
}

describe('cricketEngine', () => {
  it('excludes wides and no-balls from legal overs and computes exact run rate', () => {
    const balls: BallRow[] = [
      makeBall({ seq: 1, ball_in_over: 1, is_legal: true, runs_bat: 4, total_runs: 4 }),
      makeBall({ seq: 2, ball_in_over: 1, is_legal: false, extras: 1, extra_type: 'wide', total_runs: 1 }),
      makeBall({ seq: 3, ball_in_over: 2, is_legal: true, runs_bat: 6, total_runs: 6 }),
      makeBall({ seq: 4, ball_in_over: 3, is_legal: true, is_wicket: true, wicket_kind: 'caught', dismissed_player: 'R. Sharma' }),
    ];
    const card = computeScorecard(balls, 5, 1, null);
    expect(card.innings1.runs).toBe(11);
    expect(card.innings1.wickets).toBe(1);
    expect(card.innings1.legalBalls).toBe(3);
    expect(card.innings1.overs).toBe('0.3');
    expect(card.innings1.runRate).toBe(22);
    expect(card.nextPredictableOver).toBe(2); // over 1 already started
  });

  it('transitions from over 1 ball 6 (0.6) to over 2 ball 1 (1.1) and rotates strike', () => {
    const balls: BallRow[] = Array.from({ length: 6 }, (_, i) =>
      makeBall({ seq: i + 1, over_num: 1, ball_in_over: i + 1, runs_bat: 0, total_runs: 0 })
    );
    const next = planNextDelivery(balls, {
      oversLimit: 5,
      currentInnings: 1,
      targetRuns: null,
      teamA: 'IND',
      teamB: 'AUS',
    });
    expect(next.overNum).toBe(2);
    expect(next.ballInOver).toBe(1);
    expect(next.striker).toBe('Y. Jaiswal'); // rotated at end of over 1
  });

  it('handles non-striker run-out accurately in both summarizeInnings and planNextDelivery', () => {
    const b1 = makeBall({
      seq: 1,
      ball_in_over: 1,
      is_legal: true,
      is_wicket: true,
      wicket_kind: 'run out',
      dismissed_player: 'Y. Jaiswal', // non-striker hasn't faced a ball yet
    });
    const card = computeScorecard([b1], 5, 1, null);
    const sharma = card.innings1.batting.find((b) => b.name === 'R. Sharma');
    const jaiswal = card.innings1.batting.find((b) => b.name === 'Y. Jaiswal');
    expect(sharma?.out).toBe(false);
    expect(jaiswal?.out).toBe(true);
    expect(jaiswal?.dismissal).toBe('run out');
    expect(card.innings1.bowling[0].wickets).toBe(0); // bowler not credited for run out

    const next = planNextDelivery([b1], {
      oversLimit: 5,
      currentInnings: 1,
      targetRuns: null,
      teamA: 'IND',
      teamB: 'AUS',
    });
    expect(next.striker).toBe('R. Sharma');
    expect(next.nonStriker).toBe('V. Kohli');
  });

  it('handles retired hurt without incrementing wickets and handles byes/legbyes/noballs', () => {
    const balls: BallRow[] = [
      makeBall({ seq: 1, ball_in_over: 1, extra_type: 'bye', runs_bat: 0, extras: 1, total_runs: 1 }),
      makeBall({ seq: 2, ball_in_over: 2, striker: 'Y. Jaiswal', non_striker: 'R. Sharma', extra_type: 'legbye', runs_bat: 0, extras: 2, total_runs: 2 }),
      makeBall({ seq: 3, ball_in_over: 2, is_legal: false, striker: 'Y. Jaiswal', non_striker: 'R. Sharma', extra_type: 'noball', runs_bat: 4, extras: 1, total_runs: 5 }),
      makeBall({ seq: 4, ball_in_over: 3, striker: 'Y. Jaiswal', non_striker: 'R. Sharma', is_wicket: false, wicket_kind: 'retired hurt', dismissed_player: 'Y. Jaiswal' }),
    ];
    const card = computeScorecard(balls, 5, 1, null);
    expect(card.innings1.runs).toBe(8);
    expect(card.innings1.wickets).toBe(0);
    expect(card.innings1.legalBalls).toBe(3);
    expect(card.innings1.batting.find((b) => b.name === 'Y. Jaiswal')?.dismissal).toBe('retired hurt');

    const next = planNextDelivery(balls, {
      oversLimit: 5,
      currentInnings: 1,
      targetRuns: null,
      teamA: 'IND',
      teamB: 'AUS',
    });
    expect(next.striker).toBe('V. Kohli');
    expect(next.nonStriker).toBe('R. Sharma');
  });

  it('rotates strike properly on odd runs, wicket on 6th ball, and completes innings on target chase', () => {
    const balls: BallRow[] = [
      makeBall({ seq: 1, ball_in_over: 1, runs_bat: 1, total_runs: 1 }),
      makeBall({ seq: 2, ball_in_over: 2, striker: 'Y. Jaiswal', non_striker: 'R. Sharma', runs_bat: 0, total_runs: 0 }),
      makeBall({ seq: 3, ball_in_over: 3, striker: 'Y. Jaiswal', non_striker: 'R. Sharma', runs_bat: 0, total_runs: 0 }),
      makeBall({ seq: 4, ball_in_over: 4, striker: 'Y. Jaiswal', non_striker: 'R. Sharma', runs_bat: 0, total_runs: 0 }),
      makeBall({ seq: 5, ball_in_over: 5, striker: 'Y. Jaiswal', non_striker: 'R. Sharma', runs_bat: 0, total_runs: 0 }),
      makeBall({ seq: 6, ball_in_over: 6, striker: 'Y. Jaiswal', non_striker: 'R. Sharma', is_wicket: true, wicket_kind: 'caught', dismissed_player: 'Y. Jaiswal' }),
    ];
    const nextOver2 = planNextDelivery(balls, {
      oversLimit: 5,
      currentInnings: 1,
      targetRuns: null,
      teamA: 'IND',
      teamB: 'AUS',
    });
    // Y. Jaiswal dismissed -> replaced by V. Kohli at striker end, then over ends -> rotated so R. Sharma is on strike
    expect(nextOver2.striker).toBe('R. Sharma');
    expect(nextOver2.nonStriker).toBe('V. Kohli');

    const chaseBall = planNextDelivery([], {
      oversLimit: 5,
      currentInnings: 2,
      targetRuns: 4,
      teamA: 'IND',
      teamB: 'AUS',
    }, { runs: 4 });
    expect(chaseBall.completesInnings).toBe(true);
    expect(chaseBall.completesMatch).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `npm --workspace=apps/server run test -- test/cricketEngine.test.ts`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `apps/server/src/domain/cricketEngine.ts`**

```ts
export type ExtraType = 'none' | 'wide' | 'noball' | 'bye' | 'legbye';

export interface BallRow {
  seq: number;
  cycle: number;
  innings: 1 | 2;
  over_num: number;
  ball_in_over: number;
  is_legal: boolean;
  runs_bat: number;
  extras: number;
  extra_type: ExtraType;
  total_runs: number;
  is_wicket: boolean;
  wicket_kind: string | null;
  dismissed_player: string | null;
  striker: string;
  non_striker: string;
  bowler: string;
  commentary: string | null;
  created_at?: string;
}

export interface BattingEntry {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
  dismissal: string | null;
}

export interface BowlingEntry {
  name: string;
  legalBalls: number;
  overs: string;
  runs: number;
  wickets: number;
  economy: number;
}

export interface InningsSummary {
  innings: 1 | 2;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  batting: BattingEntry[];
  bowling: BowlingEntry[];
  fallOfWickets: Array<{ wicket: number; score: number; over: string; batter: string }>;
  recentBalls: Array<{ seq: number; label: string; isWicket: boolean; isBoundary: boolean }>;
}

export interface MatchScorecard {
  currentInnings: 1 | 2;
  targetRuns: number | null;
  nextPredictableOver: number;
  innings1: InningsSummary;
  innings2: InningsSummary;
  resultText: string | null;
}

export interface DeliveryOverride {
  runs?: number;
  isWicket?: boolean;
  extraType?: ExtraType;
  wicketKind?: string;
  dismissedEnd?: 'striker' | 'non_striker';
}

export interface NextDeliveryPlan {
  innings: 1 | 2;
  overNum: number;
  ballInOver: number;
  isLegal: boolean;
  runsBat: number;
  extras: number;
  extraType: ExtraType;
  totalRuns: number;
  isWicket: boolean;
  wicketKind: string | null;
  dismissedPlayer: string | null;
  striker: string;
  nonStriker: string;
  bowler: string;
  completesOver: boolean;
  completesInnings: boolean;
  completesMatch: boolean;
  newTargetRuns: number | null;
}

export const TEAM_LINEUPS: Record<string, { batters: string[]; bowlers: string[] }> = {
  IND: {
    batters: ['R. Sharma', 'Y. Jaiswal', 'V. Kohli', 'S. Yadav', 'R. Pant', 'H. Pandya', 'R. Jadeja', 'A. Patel', 'K. Yadav', 'J. Bumrah', 'M. Siraj'],
    bowlers: ['J. Bumrah', 'M. Siraj', 'A. Singh', 'H. Pandya', 'K. Yadav'],
  },
  AUS: {
    batters: ['T. Head', 'M. Marsh', 'S. Smith', 'G. Maxwell', 'M. Stoinis', 'T. David', 'J. Inglis', 'P. Cummins', 'M. Starc', 'A. Zampa', 'J. Hazlewood'],
    bowlers: ['M. Starc', 'P. Cummins', 'J. Hazlewood', 'A. Zampa', 'G. Maxwell'],
  },
};

export function formatOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

function ballLabel(b: BallRow): string {
  if (b.is_wicket) return 'W';
  if (b.extra_type === 'wide') return b.total_runs > 1 ? `${b.total_runs}wd` : 'wd';
  if (b.extra_type === 'noball') return b.total_runs > 1 ? `${b.total_runs}nb` : 'nb';
  if (b.extra_type === 'bye') return `${b.extras}b`;
  if (b.extra_type === 'legbye') return `${b.extras}lb`;
  return String(b.runs_bat);
}

function summarizeInnings(balls: BallRow[], inningsNum: 1 | 2): InningsSummary {
  const innBalls = balls.filter((b) => b.innings === inningsNum);
  const batMap = new Map<string, BattingEntry>();
  const bowlMap = new Map<string, BowlingEntry>();
  const fow: InningsSummary['fallOfWickets'] = [];
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const b of innBalls) {
    runs += b.total_runs;
    if (b.is_legal) legalBalls += 1;

    if (!batMap.has(b.striker)) {
      batMap.set(b.striker, { name: b.striker, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, out: false, dismissal: null });
    }
    const bat = batMap.get(b.striker)!;
    if (b.extra_type !== 'wide') bat.balls += 1;
    bat.runs += b.runs_bat;
    if (b.runs_bat === 4) bat.fours += 1;
    if (b.runs_bat === 6) bat.sixes += 1;
    bat.strikeRate = bat.balls > 0 ? Number(((bat.runs * 100) / bat.balls).toFixed(2)) : 0;

    if (!bowlMap.has(b.bowler)) {
      bowlMap.set(b.bowler, { name: b.bowler, legalBalls: 0, overs: '0.0', runs: 0, wickets: 0, economy: 0 });
    }
    const bowl = bowlMap.get(b.bowler)!;
    if (b.is_legal) bowl.legalBalls += 1;
    if (b.extra_type !== 'bye' && b.extra_type !== 'legbye') bowl.runs += b.total_runs;
    bowl.overs = formatOvers(bowl.legalBalls);
    bowl.economy = bowl.legalBalls > 0 ? Number(((bowl.runs * 6) / bowl.legalBalls).toFixed(2)) : 0;

    if (b.is_wicket) {
      wickets += 1;
      const outName = b.dismissed_player ?? b.striker;
      if (!batMap.has(outName)) {
        batMap.set(outName, { name: outName, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, out: false, dismissal: null });
      }
      const outBat = batMap.get(outName)!;
      outBat.out = true;
      outBat.dismissal = b.wicket_kind ?? 'out';
      if (b.wicket_kind !== 'run out') bowl.wickets += 1;
      fow.push({ wicket: wickets, score: runs, over: formatOvers(legalBalls), batter: outName });
    } else if (b.wicket_kind === 'retired hurt' && b.dismissed_player) {
      if (!batMap.has(b.dismissed_player)) {
        batMap.set(b.dismissed_player, { name: b.dismissed_player, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, out: false, dismissal: null });
      }
      batMap.get(b.dismissed_player)!.dismissal = 'retired hurt';
    }
  }

  return {
    innings: inningsNum,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: legalBalls > 0 ? Number(((runs * 6) / legalBalls).toFixed(2)) : 0,
    batting: Array.from(batMap.values()),
    bowling: Array.from(bowlMap.values()),
    fallOfWickets: fow,
    recentBalls: innBalls.slice(-12).map((b) => ({
      seq: b.seq,
      label: ballLabel(b),
      isWicket: b.is_wicket,
      isBoundary: b.runs_bat === 4 || b.runs_bat === 6,
    })),
  };
}

export function computeScorecard(
  balls: BallRow[],
  oversLimit: number,
  currentInnings: number,
  targetRuns: number | null
): MatchScorecard {
  const inn1 = summarizeInnings(balls, 1);
  const inn2 = summarizeInnings(balls, 2);
  const active = currentInnings === 2 ? inn2 : inn1;
  const activeBalls = balls.filter((b) => b.innings === currentInnings);
  const highestStartedOver = activeBalls.reduce((max, b) => Math.max(max, b.over_num), 0);
  const completedOvers = Math.floor(active.legalBalls / 6);
  const nextPredictableOver = Math.min(oversLimit + 1, Math.max(highestStartedOver + 1, completedOvers + 1));

  let resultText: string | null = null;
  if (currentInnings === 2 && targetRuns !== null) {
    if (inn2.runs >= targetRuns) {
      resultText = `Chasing side won by ${10 - inn2.wickets} wickets`;
    } else if (inn2.legalBalls >= oversLimit * 6 || inn2.wickets >= 10) {
      resultText = inn2.runs === targetRuns - 1 ? 'Match Tied' : `Defending side won by ${targetRuns - 1 - inn2.runs} runs`;
    }
  }

  return {
    currentInnings: currentInnings === 2 ? 2 : 1,
    targetRuns,
    nextPredictableOver,
    innings1: inn1,
    innings2: inn2,
    resultText,
  };
}

function pickRandomOutcome(): { extraType: ExtraType; runsBat: number; extras: number; isWicket: boolean; wicketKind: string | null } {
  const r = Math.random();
  if (r < 0.05) return { extraType: 'wide', runsBat: 0, extras: 1, isWicket: false, wicketKind: null };
  if (r < 0.07) return { extraType: 'noball', runsBat: 1, extras: 1, isWicket: false, wicketKind: null };
  if (r < 0.13) return { extraType: 'none', runsBat: 0, extras: 0, isWicket: true, wicketKind: Math.random() < 0.6 ? 'caught' : 'bowled' };
  if (r < 0.35) return { extraType: 'none', runsBat: 0, extras: 0, isWicket: false, wicketKind: null };
  if (r < 0.67) return { extraType: 'none', runsBat: 1, extras: 0, isWicket: false, wicketKind: null };
  if (r < 0.78) return { extraType: 'none', runsBat: 2, extras: 0, isWicket: false, wicketKind: null };
  if (r < 0.91) return { extraType: 'none', runsBat: 4, extras: 0, isWicket: false, wicketKind: null };
  return { extraType: 'none', runsBat: 6, extras: 0, isWicket: false, wicketKind: null };
}

export function planNextDelivery(
  ballsInCycle: BallRow[],
  match: { oversLimit: number; currentInnings: number; targetRuns: number | null; teamA: string; teamB: string },
  override?: DeliveryOverride
): NextDeliveryPlan {
  const innings: 1 | 2 = match.currentInnings === 2 ? 2 : 1;
  const battingTeam = innings === 1 ? match.teamA : match.teamB;
  const bowlingTeam = innings === 1 ? match.teamB : match.teamA;
  const lineup = TEAM_LINEUPS[battingTeam] ?? TEAM_LINEUPS.IND;
  const bowlers = (TEAM_LINEUPS[bowlingTeam] ?? TEAM_LINEUPS.AUS).bowlers;

  const innBalls = ballsInCycle.filter((b) => b.innings === innings);
  const legalSoFar = innBalls.filter((b) => b.is_legal).length;
  const wicketsSoFar = innBalls.filter((b) => b.is_wicket).length;
  const runsSoFar = innBalls.reduce((s, b) => s + b.total_runs, 0);

  // Derive striker/non-striker state by replaying prior balls in this innings
  let striker = lineup.batters[0];
  let nonStriker = lineup.batters[1];
  let nextBatterIdx = 2;

  for (const prev of innBalls) {
    striker = prev.striker;
    nonStriker = prev.non_striker;

    // 1. Rotate strike for completed running runs (bat runs, byes, legbyes)
    const runningRuns =
      prev.extra_type === 'bye' || prev.extra_type === 'legbye' ? prev.extras : prev.runs_bat;
    if (runningRuns % 2 === 1) {
      [striker, nonStriker] = [nonStriker, striker];
    }

    // 2. Replace dismissed or retired-hurt batter at the exact end they occupied
    if (prev.is_wicket || prev.wicket_kind === 'retired hurt') {
      const replacement = lineup.batters[nextBatterIdx] ?? `Batter ${nextBatterIdx + 1}`;
      nextBatterIdx += 1;
      const leaving = prev.dismissed_player ?? prev.striker;
      if (leaving === nonStriker) {
        nonStriker = replacement;
      } else {
        striker = replacement;
      }
    }

    // 3. Rotate ends after the 6th legal ball of the over
    if (prev.is_legal && prev.ball_in_over === 6) {
      [striker, nonStriker] = [nonStriker, striker];
    }
  }

  const overNum = Math.floor(legalSoFar / 6) + 1;
  const bowler = bowlers[(overNum - 1) % bowlers.length];

  const outcome = override
    ? (() => {
        const extraType = override.extraType ?? 'none';
        const r = override.runs ?? 0;
        const isRetiredHurt = override.wicketKind === 'retired hurt';
        return {
          extraType,
          runsBat: extraType === 'none' || extraType === 'noball' ? r : 0,
          extras:
            extraType === 'wide'
              ? 1 + r
              : extraType === 'noball'
              ? 1
              : extraType === 'bye' || extraType === 'legbye'
              ? r
              : 0,
          isWicket: isRetiredHurt ? false : Boolean(override.isWicket),
          wicketKind: isRetiredHurt
            ? 'retired hurt'
            : override.isWicket
            ? (override.wicketKind ?? 'caught')
            : null,
        };
      })()
    : pickRandomOutcome();

  const isLegal = outcome.extraType !== 'wide' && outcome.extraType !== 'noball';
  // Illegal deliveries preserve current legal ball index (0..5) within overNum without advancing overs
  const ballInOver = isLegal ? (legalSoFar % 6) + 1 : legalSoFar % 6;
  const totalRuns = outcome.runsBat + outcome.extras;
  const newLegal = legalSoFar + (isLegal ? 1 : 0);
  const newWickets = wicketsSoFar + (outcome.isWicket ? 1 : 0);
  const newTotalRuns = runsSoFar + totalRuns;

  const completesOver = isLegal && ballInOver === 6;
  const chasedDown = innings === 2 && match.targetRuns !== null && newTotalRuns >= match.targetRuns;
  const completesInnings = newWickets >= 10 || newLegal >= match.oversLimit * 6 || chasedDown;
  const completesMatch = innings === 2 && completesInnings;
  const newTargetRuns = innings === 1 && completesInnings ? newTotalRuns + 1 : match.targetRuns;
  const dismissedPlayer =
    outcome.isWicket || outcome.wicketKind === 'retired hurt'
      ? override?.dismissedEnd === 'non_striker'
        ? nonStriker
        : striker
      : null;

  return {
    innings,
    overNum,
    ballInOver,
    isLegal,
    runsBat: outcome.runsBat,
    extras: outcome.extras,
    extraType: outcome.extraType,
    totalRuns,
    isWicket: outcome.isWicket,
    wicketKind: outcome.wicketKind,
    dismissedPlayer,
    striker,
    nonStriker,
    bowler,
    completesOver,
    completesInnings,
    completesMatch,
    newTargetRuns,
  };
}
```

- [ ] **Step 4: Run test and commit**

Run: `npm --workspace=apps/server run test -- test/cricketEngine.test.ts`
Expected: PASS

```bash
git add apps/server/src/domain/cricketEngine.ts apps/server/test/cricketEngine.test.ts
git commit -m "feat(cricket): implement pure cricket scoring state machine and unit tests"
```

---

### Task 5: EventBus Abstraction & WebSocket Hub with Zero-Gap Replay

**Files:**
- Create: `apps/server/src/realtime/eventBus.ts`
- Create: `apps/server/src/realtime/wsHub.ts`
- Test: `apps/server/test/wsHub.test.ts`

**Interfaces:**
- Consumes: `Pool`, `BallRow`
- Produces:
  - `MatchEvent` union (`{ type: 'ball', seq: number, matchId: string, ball: BallRow } | { type: 'ball_commentary', matchId: string, seq: number, commentary: string } | { type: 'chat_message', matchId: string, message: unknown } | { type: 'leaderboard_update', matchId: string, leaderboard: unknown[] } | { type: 'innings_summary', matchId: string, innings: number, highlights: string[] }`)
  - `EventBus` (`publish(matchId, event)`, `subscribe(matchId, handler): () => void`)
  - `InMemoryEventBus`
  - `attachWebSocketHub(server: http.Server, pool: Pool, bus: EventBus): { close(): void }`

- [ ] **Step 1: Write failing WS zero-gap replay test**

Create `apps/server/test/wsHub.test.ts`:
```ts
import http from 'node:http';
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { InMemoryEventBus } from '../src/realtime/eventBus.js';
import { attachWebSocketHub } from '../src/realtime/wsHub.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';

describe('WebSocket Hub zero-gap replay', () => {
  const pool = createPool(dbUrl);
  const bus = new InMemoryEventBus();
  let server: http.Server;
  let port: number;
  let hub: { close(): void };

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
    await pool.query(`DELETE FROM balls WHERE match_id = 'demo'`);
    await pool.query(`UPDATE matches SET current_cycle = 1, next_seq = 3 WHERE id = 'demo'`);
    for (let seq = 1; seq <= 3; seq++) {
      await pool.query(
        `INSERT INTO balls (match_id, cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs, striker, non_striker, bowler)
         VALUES ('demo', 1, $1, 1, 1, $1, true, 1, 0, 'none', 1, 'R. Sharma', 'Y. Jaiswal', 'M. Starc')`,
        [seq]
      );
    }

    server = http.createServer();
    hub = attachWebSocketHub(server, pool, bus);
    await new Promise<void>((resolve) => server.listen(0, () => resolve()));
    port = (server.address() as { port: number }).port;
  });

  afterAll(async () => {
    hub.close();
    server.close();
    await pool.query(`DELETE FROM balls WHERE match_id = 'demo'`);
    await pool.query(`UPDATE matches SET current_cycle = 1, next_seq = 0 WHERE id = 'demo'`);
    await pool.end();
  });

  it('replays balls after since=<seq> in ascending order before live events without duplicates', async () => {
    const received: number[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=1`);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ball') {
          received.push(msg.seq);
          if (received.length === 2) {
            bus.publish('demo', {
              type: 'ball',
              matchId: 'demo',
              seq: 4,
              ball: { seq: 4 } as never,
            });
          }
          if (received.length === 3) {
            ws.close();
            resolve();
          }
        }
      });
      ws.on('error', reject);
    });

    expect(received).toEqual([2, 3, 4]);
  });

  it('handles simultaneous ball publication during replay and subsequent reconnect catch-up', async () => {
    const firstBatch: number[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      ws.on('open', () => {
        // Publish seq 5 concurrently as replay runs
        void bus.publish('demo', { type: 'ball', matchId: 'demo', seq: 5, ball: { seq: 5 } as never });
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ball') {
          firstBatch.push(msg.seq);
          if (msg.seq >= 5) {
            ws.close();
            resolve();
          }
        }
      });
      ws.on('error', reject);
    });
    expect(firstBatch).toEqual([1, 2, 3, 5]);
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `npm --workspace=apps/server run test -- test/wsHub.test.ts`
Expected: FAIL (modules not found)

- [ ] **Step 3: Implement `eventBus.ts` and `wsHub.ts`**

Create `apps/server/src/realtime/eventBus.ts`:
```ts
import { EventEmitter } from 'node:events';
import type { BallRow, MatchScorecard } from '../domain/cricketEngine.js';

export type MatchEvent =
  | { type: 'ball'; matchId: string; seq: number; ball: BallRow; scorecard?: MatchScorecard }
  | { type: 'ball_commentary'; matchId: string; seq: number; commentary: string }
  | { type: 'chat_message'; matchId: string; message: { id: string; userName: string; text: string; createdAt: string } }
  | { type: 'leaderboard_update'; matchId: string; leaderboard: Array<{ userId: string; name: string; points: number; exactHits: number }> }
  | { type: 'innings_summary'; matchId: string; innings: number; highlights: string[] };

export interface EventBus {
  publish(matchId: string, event: MatchEvent): Promise<void>;
  subscribe(matchId: string, handler: (event: MatchEvent) => void): () => void;
  close(): Promise<void>;
}

export class InMemoryEventBus implements EventBus {
  private emitter = new EventEmitter();

  async publish(matchId: string, event: MatchEvent): Promise<void> {
    this.emitter.emit(`match:${matchId}`, event);
  }

  subscribe(matchId: string, handler: (event: MatchEvent) => void): () => void {
    const channel = `match:${matchId}`;
    this.emitter.on(channel, handler);
    return () => this.emitter.off(channel, handler);
  }

  async close(): Promise<void> {
    this.emitter.removeAllListeners();
  }
}
```

Create `apps/server/src/realtime/wsHub.ts`:
```ts
import type http from 'node:http';
import { URL } from 'node:url';
import type { Pool } from 'pg';
import { WebSocketServer, WebSocket } from 'ws';
import type { EventBus, MatchEvent } from './eventBus.js';
import type { BallRow } from '../domain/cricketEngine.js';

export function attachWebSocketHub(server: http.Server, pool: Pool, bus: EventBus): { close(): void } {
  const wss = new WebSocketServer({ noServer: true });
  const aliveMap = new WeakMap<WebSocket, boolean>();

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (aliveMap.get(client) === false) {
        client.terminate();
        continue;
      }
      aliveMap.set(client, false);
      client.ping();
    }
  }, 25_000);

  server.on('upgrade', (req, socket, head) => {
    const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
    if (parsedUrl.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, parsedUrl);
    });
  });

  wss.on('connection', async (ws: WebSocket, parsedUrl: URL) => {
    aliveMap.set(ws, true);
    ws.on('pong', () => aliveMap.set(ws, true));

    const matchId = parsedUrl.searchParams.get('matchId') ?? 'demo';
    const sinceParam = Number(parsedUrl.searchParams.get('since') ?? '0');
    const since = Number.isFinite(sinceParam) && sinceParam > 0 ? Math.floor(sinceParam) : 0;

    // Subscribe BEFORE any DB await so no live event or cycle transition is ever missed
    let closed = false;
    let replaying = true;
    const liveBuffer: MatchEvent[] = [];
    let lastSentSeq = since;

    const sendEvent = (ev: MatchEvent) => {
      if (closed || ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > 1_048_576) {
        ws.terminate();
        return;
      }
      if (ev.type === 'ball') {
        if (ev.seq <= lastSentSeq) return;
        lastSentSeq = ev.seq;
        ws.send(
          JSON.stringify({
            type: 'ball',
            seq: ev.seq,
            ...ev.ball,
            ...(ev.scorecard ? { scorecard: ev.scorecard } : {}),
          })
        );
        return;
      }
      ws.send(JSON.stringify(ev));
    };

    const unsubscribe = bus.subscribe(matchId, (ev) => {
      if (closed) return;
      if (replaying) {
        liveBuffer.push(ev);
      } else {
        sendEvent(ev);
      }
    });

    const cleanup = () => {
      if (closed) return;
      closed = true;
      liveBuffer.length = 0;
      unsubscribe();
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);

    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const matchCheck = await client.query(`SELECT current_cycle FROM matches WHERE id = $1`, [matchId]);
      if (matchCheck.rows.length === 0) {
        await client.query('COMMIT');
        cleanup();
        ws.close(4004, 'Match not found');
        return;
      }
      const currentCycle: number = matchCheck.rows[0].current_cycle;

      const rowsRes =
        since > 0
          ? await client.query<BallRow>(
              `SELECT cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs,
                      is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler, commentary, created_at
               FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC`,
              [matchId, since]
            )
          : await client.query<BallRow>(
              `SELECT cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs,
                      is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler, commentary, created_at
               FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
              [matchId, currentCycle]
            );
      await client.query('COMMIT');

      if (closed) return;
      for (const row of rowsRes.rows) {
        sendEvent({ type: 'ball', matchId, seq: row.seq, ball: row });
      }
      for (const buffered of liveBuffer) {
        sendEvent(buffered);
      }
      liveBuffer.length = 0;
      replaying = false;
    } catch {
      await client.query('ROLLBACK').catch(() => {});
      cleanup();
      if (ws.readyState === WebSocket.OPEN) ws.close(1011, 'Replay failed');
    } finally {
      client.release();
    }
  });

  return {
    close() {
      clearInterval(heartbeat);
      for (const client of wss.clients) client.terminate();
      wss.close();
    },
  };
}
```

- [ ] **Step 4: Run test and commit**

Run: `npm --workspace=apps/server run test -- test/wsHub.test.ts`
Expected: PASS

```bash
git add apps/server/src/realtime/ apps/server/test/wsHub.test.ts
git commit -m "feat(ws): implement WebSocket hub with zero-gap buffer-then-flush replay"
```

---

### Task 6: Health, Matches, Balls & Admin-Only Simulate Endpoints

**Files:**
- Create: `apps/server/src/services/ballService.ts`
- Create: `apps/server/src/routes/matches.ts`
- Create: `apps/server/src/app.ts`
- Test: `apps/server/test/matches.test.ts`

**Interfaces:**
- Consumes: `Pool`, `EventBus`, `cricketEngine`, `requireAuth`, `requireRole`
- Produces:
  - `emitBall(pool: Pool, bus: EventBus, matchId: string, override?: DeliveryOverride, hooks?: EmitBallHooks): Promise<{ ball: BallRow; completesOver: boolean; completesInnings: boolean; completedInningsNum: number }>`
  - `createMatchesRouter(pool: Pool, bus: EventBus, jwtSecret: string, hooks?: EmitBallHooks): Router`
  - `createApp(deps): Express`

- [ ] **Step 1: Write failing contract tests for health, matches, balls?since, and simulate RBAC**

Create `apps/server/test/matches.test.ts`:
```ts
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { InMemoryEventBus } from '../src/realtime/eventBus.js';
import { createApp } from '../src/app.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';
const SECRET = 'test-secret-123456';

describe('Matches & Simulate contract', () => {
  const pool = createPool(dbUrl);
  const bus = new InMemoryEventBus();
  const app = createApp({ pool, bus, jwtSecret: SECRET });
  let adminToken = '';
  let fanToken = '';

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
    await pool.query(`DELETE FROM balls WHERE match_id = 'demo'`);
    await pool.query(`UPDATE matches SET current_cycle = 1, current_innings = 1, target_runs = NULL, next_seq = 0 WHERE id = 'demo'`);

    const adminRes = await request(app).post('/api/auth/login').send({
      email: 'admin@krikbuzz.local',
      password: process.env.SEED_ADMIN_PASSWORD ?? 'AdminPass123!',
    });
    adminToken = adminRes.body.token;

    const fanRes = await request(app).post('/api/auth/login').send({
      email: 'fan@krikbuzz.local',
      password: process.env.SEED_FAN_PASSWORD ?? 'FanPass123!',
    });
    fanToken = fanRes.body.token;
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM balls WHERE match_id = 'demo'`);
    await pool.query(`UPDATE matches SET current_cycle = 1, current_innings = 1, target_runs = NULL, next_seq = 0 WHERE id = 'demo'`);
    await pool.end();
  });

  it('returns { status: "ok" } on /api/health', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('enforces admin-only POST /api/matches/:id/simulate and returns balls after seq', async () => {
    expect((await request(app).post('/api/matches/demo/simulate').send({})).status).toBe(401);
    expect(
      (await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${fanToken}`).send({})).status
    ).toBe(403);

    const b1 = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 4 });
    expect(b1.status).toBe(201);
    expect(b1.body.ball.seq).toBe(1);

    const b2 = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 6 });
    expect(b2.status).toBe(201);
    expect(b2.body.ball.seq).toBe(2);

    const replay = await request(app).get('/api/matches/demo/balls?since=1');
    expect(replay.status).toBe(200);
    expect(replay.body.balls).toHaveLength(1);
    expect(replay.body.balls[0].seq).toBe(2);
  });

  it('allocates strictly monotonic seq under 10 concurrent simulate requests', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app)
          .post('/api/matches/demo/simulate')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ runs: 1 })
      )
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    const seqs = results.map((r) => r.body.ball.seq as number).sort((a, b) => a - b);
    expect(seqs).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `npm --workspace=apps/server run test -- test/matches.test.ts`
Expected: FAIL (modules not found)

- [ ] **Step 3: Implement `ballService.ts`, `routes/matches.ts`, and initial `app.ts`**

Create `apps/server/src/services/ballService.ts`:
```ts
import type { Pool } from 'pg';
import { computeScorecard, planNextDelivery, type BallRow, type DeliveryOverride, type MatchScorecard } from '../domain/cricketEngine.js';
import type { EventBus } from '../realtime/eventBus.js';

export interface EmitBallHooks {
  onOverCompleted?: (matchId: string, cycle: number, innings: number, overNum: number) => Promise<void>;
  onBallCreated?: (matchId: string, ball: BallRow) => void;
  onInningsCompleted?: (matchId: string, cycle: number, innings: number) => void;
}

export async function emitBall(
  pool: Pool,
  bus: EventBus,
  matchId: string,
  override?: DeliveryOverride,
  hooks?: EmitBallHooks
): Promise<{ ball: BallRow; cycle: number; completesOver: boolean; completesInnings: boolean; scorecard: MatchScorecard }> {
  const client = await pool.connect();
  let insertedBall!: BallRow;
  let scorecard!: MatchScorecard;
  let cycle = 1;
  let completesOver = false;
  let completesInnings = false;
  let completedInningsNum = 1;

  try {
    await client.query('BEGIN');
    const matchRes = await client.query(
      `SELECT id, team_a, team_b, overs_limit, current_cycle, current_innings, target_runs, next_seq
       FROM matches WHERE id = $1 FOR UPDATE`,
      [matchId]
    );
    if (matchRes.rows.length === 0) {
      throw new Error(`Match ${matchId} not found`);
    }
    const m = matchRes.rows[0];
    cycle = m.current_cycle;
    const seq = m.next_seq + 1;

    const cycleBallsRes = await client.query<BallRow>(
      `SELECT cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs,
              is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler, commentary
       FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
      [matchId, cycle]
    );

    const plan = planNextDelivery(
      cycleBallsRes.rows,
      {
        oversLimit: m.overs_limit,
        currentInnings: m.current_innings,
        targetRuns: m.target_runs,
        teamA: m.team_a,
        teamB: m.team_b,
      },
      override
    );

    const insertRes = await client.query<BallRow>(
      `INSERT INTO balls (
         match_id, cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras,
         extra_type, total_runs, is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       RETURNING cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras,
                 extra_type, total_runs, is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler, commentary, created_at`,
      [
        matchId, cycle, seq, plan.innings, plan.overNum, plan.ballInOver, plan.isLegal,
        plan.runsBat, plan.extras, plan.extraType, plan.totalRuns, plan.isWicket,
        plan.wicketKind, plan.dismissedPlayer, plan.striker, plan.nonStriker, plan.bowler,
      ]
    );
    insertedBall = insertRes.rows[0];
    completesOver = plan.completesOver;
    completesInnings = plan.completesInnings;
    completedInningsNum = plan.innings;

    const updatedInnings = plan.completesMatch ? 1 : plan.completesInnings ? 2 : m.current_innings;
    const updatedTarget = plan.completesMatch ? null : plan.completesInnings ? plan.newTargetRuns : m.target_runs;
    scorecard = computeScorecard(
      [...cycleBallsRes.rows, insertedBall],
      m.overs_limit,
      plan.completesMatch ? 2 : updatedInnings,
      plan.completesMatch ? m.target_runs : updatedTarget
    );

    if (plan.completesMatch) {
      await client.query(
        `UPDATE matches SET next_seq = $2, current_cycle = current_cycle + 1, current_innings = 1, target_runs = NULL WHERE id = $1`,
        [matchId, seq]
      );
      // Retain last 100 cycles (~4+ hours at 2.5s/ball) so long-disconnected clients can still replay cleanly
      await client.query(`DELETE FROM balls WHERE match_id = $1 AND cycle < $2`, [matchId, cycle - 100]);
    } else if (plan.completesInnings) {
      await client.query(
        `UPDATE matches SET next_seq = $2, current_innings = 2, target_runs = $3 WHERE id = $1`,
        [matchId, seq, plan.newTargetRuns]
      );
    } else {
      await client.query(`UPDATE matches SET next_seq = $2 WHERE id = $1`, [matchId, seq]);
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  // Broadcast immediately (<50ms) with precomputed scorecard (avoids client thundering herd)
  await bus.publish(matchId, { type: 'ball', matchId, seq: insertedBall.seq, ball: insertedBall, scorecard });

  // Score completed over OR partial final over when innings ends early
  if ((completesOver || completesInnings) && hooks?.onOverCompleted) {
    await hooks.onOverCompleted(matchId, cycle, completedInningsNum, insertedBall.over_num);
  }
  if (completesInnings && hooks?.onInningsCompleted) {
    hooks.onInningsCompleted(matchId, cycle, completedInningsNum);
  }
  if (hooks?.onBallCreated) {
    hooks.onBallCreated(matchId, insertedBall);
  }

  return { ball: insertedBall, cycle, completesOver, completesInnings, scorecard };
}
```

Create `apps/server/src/routes/matches.ts`:
```ts
import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { computeScorecard, type BallRow } from '../domain/cricketEngine.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import type { EventBus } from '../realtime/eventBus.js';
import { emitBall, type EmitBallHooks } from '../services/ballService.js';

const simulateSchema = z
  .object({
    runs: z.number().int().min(0).max(6).optional(),
    isWicket: z.boolean().optional(),
    extraType: z.enum(['none', 'wide', 'noball', 'bye', 'legbye']).optional(),
    wicketKind: z.string().max(40).optional(),
    dismissedEnd: z.enum(['striker', 'non_striker']).optional(),
  })
  .optional();

export function createMatchesRouter(
  pool: Pool,
  bus: EventBus,
  jwtSecret: string,
  hooks?: EmitBallHooks
): Router {
  const router = Router();

  router.get(
    '/',
    asyncHandler(async (_req, res) => {
      const matchesRes = await pool.query(`SELECT * FROM matches ORDER BY id`);
      const matches = await Promise.all(
        matchesRes.rows.map(async (m) => {
          const ballsRes = await pool.query<BallRow>(
            `SELECT cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs,
                    is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler, commentary, created_at
             FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
            [m.id, m.current_cycle]
          );
          const scorecard = computeScorecard(ballsRes.rows, m.overs_limit, m.current_innings, m.target_runs);
          return {
            id: m.id,
            title: m.title,
            teamA: m.team_a,
            teamB: m.team_b,
            oversLimit: m.overs_limit,
            status: m.status,
            currentCycle: m.current_cycle,
            currentInnings: m.current_innings,
            targetRuns: m.target_runs,
            nextSeq: m.next_seq,
            scorecard,
          };
        })
      );
      res.json({ matches });
    })
  );

  router.get(
    '/:id/balls',
    asyncHandler(async (req, res) => {
      const matchId = req.params.id;
      const sinceParam = Number(req.query.since ?? '0');
      const since = Number.isFinite(sinceParam) && sinceParam > 0 ? Math.floor(sinceParam) : 0;

      const matchRes = await pool.query(`SELECT current_cycle FROM matches WHERE id = $1`, [matchId]);
      if (matchRes.rows.length === 0) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }

      const ballsRes =
        since > 0
          ? await pool.query<BallRow>(
              `SELECT cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs,
                      is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler, commentary, created_at
               FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC`,
              [matchId, since]
            )
          : await pool.query<BallRow>(
              `SELECT cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs,
                      is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler, commentary, created_at
               FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
              [matchId, matchRes.rows[0].current_cycle]
            );

      res.json({ balls: ballsRes.rows });
    })
  );

  router.post(
    '/:id/simulate',
    requireAuth(jwtSecret),
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      const parsed = simulateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid simulate payload' });
        return;
      }
      const result = await emitBall(pool, bus, req.params.id, parsed.data, hooks);
      res.status(201).json({ ball: result.ball, cycle: result.cycle, scorecard: result.scorecard });
    })
  );

  return router;
}
```

Create `apps/server/src/app.ts`:
```ts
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
```

- [ ] **Step 4: Run tests and commit**

Run: `npm --workspace=apps/server run test -- test/matches.test.ts`
Expected: PASS

```bash
git add apps/server/src/services/ballService.ts apps/server/src/routes/matches.ts apps/server/src/app.ts apps/server/test/matches.test.ts
git commit -m "feat(balls): add ball persistence, GET /balls?since, and admin simulate endpoint"
```


---

### Task 7: Predictions Locking, Scoring & Live Leaderboard

**Files:**
- Create: `apps/server/src/services/predictionService.ts`
- Create: `apps/server/src/routes/predictions.ts`
- Test: `apps/server/test/predictions.test.ts`

**Interfaces:**
- Consumes: `Pool`, `EventBus`, `requireAuth`
- Produces:
  - `Bucket = '0-5' | '6-10' | '11+'`
  - `scoreBucket(predicted: Bucket, actualRuns: number): number` (`10` exact, `3` adjacent, `0` otherwise)
  - `placePrediction(pool: Pool, matchId: string, userId: string, innings: number, over: number, bucket: Bucket)`
  - `scoreCompletedOver(pool: Pool, bus: EventBus, matchId: string, cycle: number, innings: number, overNum: number): Promise<void>`
  - `getLeaderboard(pool: Pool, matchId: string): Promise<LeaderboardRow[]>`
  - `createPredictionsRouter(pool: Pool, jwtSecret: string): Router`

- [ ] **Step 1: Write failing predictions & leaderboard tests**

Create `apps/server/test/predictions.test.ts`:
```ts
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { InMemoryEventBus } from '../src/realtime/eventBus.js';
import { createApp } from '../src/app.js';
import { createPredictionsRouter } from '../src/routes/predictions.js';
import { scoreBucket, scoreCompletedOver } from '../src/services/predictionService.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';
const SECRET = 'test-secret-123456';

describe('Predictions & Leaderboard', () => {
  const pool = createPool(dbUrl);
  const bus = new InMemoryEventBus();
  const app = createApp({
    pool,
    bus,
    jwtSecret: SECRET,
    extraRouters: (a) => a.use('/api/matches', createPredictionsRouter(pool, SECRET)),
  });
  let fanToken = '';
  let adminToken = '';

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
    await pool.query(`DELETE FROM predictions WHERE match_id = 'demo'`);
    await pool.query(`DELETE FROM balls WHERE match_id = 'demo'`);
    await pool.query(`UPDATE matches SET current_cycle = 1, current_innings = 1, target_runs = NULL, next_seq = 0 WHERE id = 'demo'`);

    fanToken = (
      await request(app).post('/api/auth/login').send({ email: 'fan@krikbuzz.local', password: process.env.SEED_FAN_PASSWORD ?? 'FanPass123!' })
    ).body.token;
    adminToken = (
      await request(app).post('/api/auth/login').send({ email: 'admin@krikbuzz.local', password: process.env.SEED_ADMIN_PASSWORD ?? 'AdminPass123!' })
    ).body.token;
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM predictions WHERE match_id = 'demo'`);
    await pool.query(`DELETE FROM balls WHERE match_id = 'demo'`);
    await pool.query(`UPDATE matches SET current_cycle = 1, current_innings = 1, target_runs = NULL, next_seq = 0 WHERE id = 'demo'`);
    await pool.end();
  });

  it('computes 10 for exact, 3 for adjacent, 0 for far bucket', () => {
    expect(scoreBucket('0-5', 4)).toBe(10);
    expect(scoreBucket('0-5', 8)).toBe(3);
    expect(scoreBucket('0-5', 14)).toBe(0);
    expect(scoreBucket('6-10', 2)).toBe(3);
    expect(scoreBucket('6-10', 12)).toBe(3);
    expect(scoreBucket('11+', 9)).toBe(3);
    expect(scoreBucket('11+', 5)).toBe(0);
  });

  it('enforces one prediction per over, locks after over starts, and updates leaderboard', async () => {
    const p1 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    expect(p1.status).toBe(201);

    const dup = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(dup.status).toBe(409);

    // Bowl 6 balls of 1 run each (6 total -> exact match for '6-10')
    for (let i = 0; i < 6; i++) {
      await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runs: 1 });
    }

    // Over 1 started & ended -> locked now
    const locked = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    expect(locked.status).toBe(409);

    await scoreCompletedOver(pool, bus, 'demo', 1, 1, 1);
    // Calling scoreCompletedOver twice must be idempotent (never double-award points)
    await scoreCompletedOver(pool, bus, 'demo', 1, 1, 1);

    const lb = await request(app).get('/api/matches/demo/leaderboard');
    expect(lb.status).toBe(200);
    expect(lb.body.leaderboard[0].points).toBe(10);
  });

  it('rejects concurrent duplicate predictions and locks atomically against ball 1', async () => {
    const email = `p-conc-${Date.now()}@example.com`;
    const u = await request(app).post('/api/auth/signup').send({ email, password: 'Password123!', name: 'Conc Fan' });
    const token = u.body.token as string;

    const [r1, r2] = await Promise.all([
      request(app).post('/api/matches/demo/predictions').set('Authorization', `Bearer ${token}`).send({ innings: 1, over: 2, bucket: '0-5' }),
      request(app).post('/api/matches/demo/predictions').set('Authorization', `Bearer ${token}`).send({ innings: 1, over: 2, bucket: '6-10' }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `npm --workspace=apps/server run test -- test/predictions.test.ts`
Expected: FAIL (modules not found)

- [ ] **Step 3: Implement `predictionService.ts` and `routes/predictions.ts`**

Create `apps/server/src/services/predictionService.ts`:
```ts
import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type { EventBus } from '../realtime/eventBus.js';

export type Bucket = '0-5' | '6-10' | '11+';

export interface LeaderboardRow {
  userId: string;
  name: string;
  points: number;
  exactHits: number;
}

const BUCKET_INDEX: Record<Bucket, number> = {
  '0-5': 0,
  '6-10': 1,
  '11+': 2,
};

export function actualBucketForRuns(runs: number): Bucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function scoreBucket(predicted: Bucket, actualRuns: number): number {
  const actual = actualBucketForRuns(actualRuns);
  const diff = Math.abs(BUCKET_INDEX[predicted] - BUCKET_INDEX[actual]);
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

export class PredictionError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function placePrediction(
  pool: Pool,
  matchId: string,
  userId: string,
  innings: number,
  over: number,
  bucket: Bucket
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // FOR SHARE blocks until any concurrent emitBall (FOR UPDATE) commits
    const matchRes = await client.query(
      `SELECT current_cycle, current_innings, overs_limit FROM matches WHERE id = $1 FOR SHARE`,
      [matchId]
    );
    if (matchRes.rows.length === 0) {
      throw new PredictionError(404, 'Match not found');
    }
    const m = matchRes.rows[0];
    if (over < 1 || over > m.overs_limit) {
      throw new PredictionError(400, `Over must be between 1 and ${m.overs_limit}`);
    }
    if (innings < m.current_innings) {
      throw new PredictionError(409, 'Innings already completed');
    }

    const startedRes = await client.query(
      `SELECT 1 FROM balls WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_num = $4 LIMIT 1`,
      [matchId, m.current_cycle, innings, over]
    );
    if (startedRes.rows.length > 0) {
      throw new PredictionError(409, `Predictions locked: over ${over} has already started`);
    }

    const id = crypto.randomUUID();
    const res = await client.query(
      `INSERT INTO predictions (id, match_id, cycle, user_id, innings, over_num, bucket)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, match_id, cycle, innings, over_num AS "over", bucket, points_awarded, created_at`,
      [id, matchId, m.current_cycle, userId, innings, over, bucket]
    );
    await client.query('COMMIT');
    return res.rows[0];
  } catch (err: unknown) {
    await client.query('ROLLBACK').catch(() => {});
    if ((err as { code?: string })?.code === '23505') {
      throw new PredictionError(409, 'You have already predicted this over');
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function getLeaderboard(pool: Pool, matchId: string, cycleFilter?: number): Promise<LeaderboardRow[]> {
  const res =
    cycleFilter !== undefined
      ? await pool.query<{ user_id: string; name: string; points: string; exact_hits: string }>(
          `SELECT p.user_id, u.name,
                  COALESCE(SUM(p.points_awarded), 0) AS points,
                  COUNT(*) FILTER (WHERE p.points_awarded = 10) AS exact_hits
           FROM predictions p
           JOIN users u ON u.id = p.user_id
           WHERE p.match_id = $1 AND p.cycle = $2 AND p.points_awarded IS NOT NULL
           GROUP BY p.user_id, u.name
           ORDER BY points DESC, exact_hits DESC, u.name ASC`,
          [matchId, cycleFilter]
        )
      : await pool.query<{ user_id: string; name: string; points: string; exact_hits: string }>(
          `SELECT p.user_id, u.name,
                  COALESCE(SUM(p.points_awarded), 0) AS points,
                  COUNT(*) FILTER (WHERE p.points_awarded = 10) AS exact_hits
           FROM predictions p
           JOIN users u ON u.id = p.user_id
           WHERE p.match_id = $1 AND p.points_awarded IS NOT NULL
           GROUP BY p.user_id, u.name
           ORDER BY points DESC, exact_hits DESC, u.name ASC`,
          [matchId]
        );
  return res.rows.map((r) => ({
    userId: r.user_id,
    name: r.name,
    points: Number(r.points),
    exactHits: Number(r.exact_hits),
  }));
}

export async function scoreCompletedOver(
  pool: Pool,
  bus: EventBus,
  matchId: string,
  cycle: number,
  innings: number,
  overNum: number
): Promise<void> {
  const client = await pool.connect();
  let updatedCount = 0;

  try {
    await client.query('BEGIN');
    const runsRes = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(total_runs), 0) AS total
       FROM balls WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_num = $4`,
      [matchId, cycle, innings, overNum]
    );
    const actualRuns = Number(runsRes.rows[0]?.total ?? 0);

    const pendingRes = await client.query<{ id: string; bucket: Bucket }>(
      `SELECT id, bucket FROM predictions
       WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_num = $4 AND points_awarded IS NULL
       FOR UPDATE SKIP LOCKED`,
      [matchId, cycle, innings, overNum]
    );

    for (const row of pendingRes.rows) {
      const pts = scoreBucket(row.bucket, actualRuns);
      const upd = await client.query(
        `UPDATE predictions SET points_awarded = $2 WHERE id = $1 AND points_awarded IS NULL`,
        [row.id, pts]
      );
      updatedCount += upd.rowCount ?? 0;
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  if (updatedCount > 0) {
    const leaderboard = await getLeaderboard(pool, matchId);
    await bus.publish(matchId, { type: 'leaderboard_update', matchId, leaderboard });
  }
}
```

Create `apps/server/src/routes/predictions.ts`:
```ts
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
      const cycleParam = req.query.cycle ? Number(req.query.cycle) : undefined;
      const leaderboard = await getLeaderboard(
        pool,
        req.params.id,
        cycleParam !== undefined && Number.isFinite(cycleParam) ? cycleParam : undefined
      );
      res.json({ leaderboard });
    })
  );

  return router;
}
```

- [ ] **Step 4: Run test and commit**

Run: `npm --workspace=apps/server run test -- test/predictions.test.ts`
Expected: PASS

```bash
git add apps/server/src/services/predictionService.ts apps/server/src/routes/predictions.ts apps/server/test/predictions.test.ts
git commit -m "feat(predictions): add over-lock validation, bucket scoring, and leaderboard API"
```

---

### Task 8: AI Client Adapter (Gemini + Fallback) & Chat Moderation (`422`)

**Files:**
- Create: `apps/server/src/services/aiClient.ts`
- Create: `apps/server/src/services/moderationService.ts`
- Test: `apps/server/test/moderation.test.ts`

**Interfaces:**
- Consumes: `AppConfig` (`geminiApiKey`, `llmFallbackUrl`, `llmFallbackKey`, `llmFallbackModel`)
- Produces:
  - `AIClient` interface (`generateText(system: string, user: string, opts?: { maxTokens?: number; json?: boolean }): Promise<string | null>`)
  - `createAIClient(cfg): AIClient`
  - `moderateChatText(text: string, ai?: AIClient): Promise<{ allowed: boolean; reason?: string }>`

- [ ] **Step 1: Write failing moderation unit tests**

Create `apps/server/test/moderation.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { moderateChatText } from '../src/services/moderationService.js';
import type { AIClient } from '../src/services/aiClient.js';

describe('moderateChatText', () => {
  it('blocks explicit abuse via local filter without calling LLM', async () => {
    const res = await moderateChatText('you are an idiot and bastard');
    expect(res.allowed).toBe(false);
  });

  it('blocks subtle harassment flagged by LLM moderation', async () => {
    const mockAi: AIClient = {
      async generateText() {
        return JSON.stringify({ allowed: false, reason: 'Targeted harassment' });
      },
    };
    const res = await moderateChatText('go kill yourself loser', mockAi);
    expect(res.allowed).toBe(false);
  });

  it('allows clean cricket banter', async () => {
    const mockAi: AIClient = {
      async generateText() {
        return JSON.stringify({ allowed: true });
      },
    };
    const res = await moderateChatText('What a yorker by Bumrah!', mockAi);
    expect(res.allowed).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `npm --workspace=apps/server run test -- test/moderation.test.ts`
Expected: FAIL (modules not found)

- [ ] **Step 3: Implement `aiClient.ts` and `moderationService.ts`**

Create `apps/server/src/services/aiClient.ts`:
```ts
export interface GenerateOptions {
  maxTokens?: number;
  json?: boolean;
  timeoutMs?: number;
}

export interface AIClient {
  generateText(system: string, user: string, opts?: GenerateOptions): Promise<string | null>;
}

export function createAIClient(cfg: {
  geminiApiKey: string;
  llmFallbackUrl: string;
  llmFallbackKey: string;
  llmFallbackModel: string;
}): AIClient {
  return {
    async generateText(system, user, opts = {}) {
      const timeoutMs = opts.timeoutMs ?? 6000;
      const maxTokens = opts.maxTokens ?? 220;

      if (cfg.geminiApiKey) {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeoutMs);
          const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(cfg.geminiApiKey)}`;
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: system }] },
              contents: [{ role: 'user', parts: [{ text: user }] }],
              generationConfig: {
                maxOutputTokens: maxTokens,
                temperature: 0.2,
                ...(opts.json ? { responseMimeType: 'application/json' } : {}),
              },
            }),
          });
          clearTimeout(timer);
          if (res.ok) {
            const data = (await res.json()) as {
              candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
            };
            const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
            if (text) return text;
          }
        } catch {
          // Fall through to OpenAI-compatible fallback
        }
      }

      if (cfg.llmFallbackUrl && cfg.llmFallbackKey) {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeoutMs);
          const res = await fetch(cfg.llmFallbackUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${cfg.llmFallbackKey}`,
            },
            signal: controller.signal,
            body: JSON.stringify({
              model: cfg.llmFallbackModel,
              messages: [
                { role: 'system', content: system },
                { role: 'user', content: user },
              ],
              max_tokens: maxTokens,
              temperature: 0.2,
            }),
          });
          clearTimeout(timer);
          if (res.ok) {
            const data = (await res.json()) as {
              choices?: Array<{ message?: { content?: string } }>;
            };
            const text = data.choices?.[0]?.message?.content?.trim();
            if (text) return text;
          }
        } catch {
          return null;
        }
      }

      return null;
    },
  };
}
```

Create `apps/server/src/services/moderationService.ts`:
```ts
import type { AIClient } from './aiClient.js';

const BLOCKLIST_PATTERNS = [
  /\b(fuck|shit|bitch|bastard|asshole|cunt|dickhead|motherfucker|slut|whore|wanker)\b/i,
  /\b(kill\s+yourself|kys|die\s+you|hate\s+you\s+all|go\s+die)\b/i,
  /\b(idiot|moron|stupid\s+dog|scumbag|retard)\b/i,
  /(https?:\/\/\S+.*){2,}/i, // spam link flood
];

export type ModerationFailMode = 'local-fallback' | 'strict';

export function moderateLocalChatText(text: string): { allowed: boolean; reason?: string } {
  const trimmed = text.trim();
  if (!trimmed) return { allowed: false, reason: 'Empty message' };
  if (/(.)\1{11,}/.test(trimmed)) {
    return { allowed: false, reason: 'Repeated character spam blocked' };
  }
  for (const pattern of BLOCKLIST_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { allowed: false, reason: 'Message violates community guidelines' };
    }
  }
  return { allowed: true };
}

export async function moderateWithLLM(
  text: string,
  ai?: AIClient,
  failMode: ModerationFailMode = 'local-fallback'
): Promise<{ allowed: boolean; reason?: string; unavailable?: boolean }> {
  if (!ai) return { allowed: true };
  const raw = await ai.generateText(
    'You are a strict live-sports chat moderator. Reply ONLY in JSON: {"allowed": boolean, "reason": string}. Block hate speech, slurs, threats, profanity, harassment, or spam.',
    `Message: ${JSON.stringify(text.trim())}`,
    { json: true, maxTokens: 80, timeoutMs: 3000 }
  );
  if (!raw) {
    if (failMode === 'strict') {
      return { allowed: false, reason: 'Moderation service temporarily unavailable', unavailable: true };
    }
    return { allowed: true };
  }
  try {
    const parsed = JSON.parse(raw) as { allowed?: boolean; reason?: string };
    if (parsed.allowed === false) {
      return { allowed: false, reason: parsed.reason ?? 'Blocked by AI moderation' };
    }
  } catch {
    if (failMode === 'strict') {
      return { allowed: false, reason: 'Moderation validation error', unavailable: true };
    }
  }
  return { allowed: true };
}

export async function moderateChatText(
  text: string,
  ai?: AIClient,
  failMode: ModerationFailMode = 'local-fallback'
): Promise<{ allowed: boolean; reason?: string; unavailable?: boolean }> {
  const local = moderateLocalChatText(text);
  if (!local.allowed) return local;
  return moderateWithLLM(text, ai, failMode);
}
```

- [ ] **Step 4: Run test and commit**

Run: `npm --workspace=apps/server run test -- test/moderation.test.ts`
Expected: PASS

```bash
git add apps/server/src/services/aiClient.ts apps/server/src/services/moderationService.ts apps/server/test/moderation.test.ts
git commit -m "feat(ai): add Gemini + fallback provider adapter and chat moderation"
```

---

### Task 9: Fan Chat, Sliding-Window Rate Limit (5/10s) & HTTP 422 Moderation Route

**Files:**
- Create: `apps/server/src/services/rateLimitService.ts`
- Create: `apps/server/src/services/chatService.ts`
- Create: `apps/server/src/routes/chat.ts`
- Test: `apps/server/test/chat.test.ts`

**Interfaces:**
- Consumes: `Pool`, `EventBus`, `AIClient`, `requireAuth`, `Redis`
- Produces:
  - `RateLimiter` (`check(key: string, limit: number, windowMs: number): Promise<boolean>`)
  - `createRedisRateLimiter(redis: Redis): RateLimiter`
  - `InMemoryRateLimiter`
  - `createChatRouter(pool: Pool, bus: EventBus, rateLimiter: RateLimiter, jwtSecret: string, ai?: AIClient): Router`

- [ ] **Step 1: Write failing chat rate-limit & 422 moderation tests**

Create `apps/server/test/chat.test.ts`:
```ts
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { InMemoryEventBus } from '../src/realtime/eventBus.js';
import { createApp } from '../src/app.js';
import { InMemoryRateLimiter } from '../src/services/rateLimitService.js';
import { createChatRouter } from '../src/routes/chat.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';
const SECRET = 'test-secret-123456';

describe('Fan Chat rate limit and 422 moderation', () => {
  const pool = createPool(dbUrl);
  const bus = new InMemoryEventBus();
  const rateLimiter = new InMemoryRateLimiter();
  const app = createApp({
    pool,
    bus,
    jwtSecret: SECRET,
    extraRouters: (a) => a.use('/api/matches', createChatRouter(pool, bus, rateLimiter, SECRET)),
  });
  let fanToken = '';

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
    await pool.query(`DELETE FROM chat_messages WHERE match_id = 'demo'`);
    fanToken = (
      await request(app).post('/api/auth/login').send({ email: 'fan@krikbuzz.local', password: process.env.SEED_FAN_PASSWORD ?? 'FanPass123!' })
    ).body.token;
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM chat_messages WHERE match_id = 'demo'`);
    await pool.end();
  });

  it('returns 422 on abusive chat and enforces 5 messages per 10 seconds (429 on 6th)', async () => {
    const abused = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'you are an idiot' });
    expect(abused.status).toBe(422);

    for (let i = 1; i <= 5; i++) {
      const ok = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ text: `Go India #${i}` });
      expect(ok.status).toBe(201);
    }

    const limited = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'Message 6' });
    expect(limited.status).toBe(429);
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `npm --workspace=apps/server run test -- test/chat.test.ts`
Expected: FAIL (modules not found)

- [ ] **Step 3: Implement `rateLimitService.ts`, `chatService.ts`, and `routes/chat.ts`**

Create `apps/server/src/services/rateLimitService.ts`:
```ts
import crypto from 'node:crypto';
import type { Redis } from 'ioredis';

export interface RateLimiter {
  allow(key: string, limit: number, windowMs: number): Promise<boolean>;
}

export class InMemoryRateLimiter implements RateLimiter {
  private buckets = new Map<string, number[]>();

  async allow(key: string, limit: number, windowMs: number): Promise<boolean> {
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= limit) {
      this.buckets.set(key, recent);
      return false;
    }
    recent.push(now);
    this.buckets.set(key, recent);
    return true;
  }
}

const SLIDING_WINDOW_LUA = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, ARGV[1])
local count = redis.call('ZCARD', KEYS[1])
if count >= tonumber(ARGV[2]) then
  return 0
end
redis.call('ZADD', KEYS[1], ARGV[3], ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[5])
return 1
`;

export function createRedisRateLimiter(redis: Redis): RateLimiter {
  return {
    async allow(key, limit, windowMs) {
      const now = Date.now();
      const cutoff = now - windowMs;
      const member = `${now}:${crypto.randomUUID()}`;
      const allowed = await redis.eval(
        SLIDING_WINDOW_LUA,
        1,
        key,
        cutoff,
        limit,
        now,
        member,
        windowMs
      );
      return Number(allowed) === 1;
    },
  };
}
```

Create `apps/server/src/services/chatService.ts`:
```ts
import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type { EventBus } from '../realtime/eventBus.js';

export async function postChatMessage(
  pool: Pool,
  bus: EventBus,
  matchId: string,
  userId: string,
  userName: string,
  text: string
) {
  const id = crypto.randomUUID();
  const res = await pool.query(
    `INSERT INTO chat_messages (id, match_id, user_id, user_name, text)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, match_id, user_id, user_name AS "userName", text, created_at AS "createdAt"`,
    [id, matchId, userId, userName, text]
  );
  const message = res.rows[0];
  await bus.publish(matchId, {
    type: 'chat_message',
    matchId,
    message: {
      id: message.id,
      userName: message.userName,
      text: message.text,
      createdAt: message.createdAt,
    },
  });
  return message;
}

export async function listChatMessages(pool: Pool, matchId: string, limit = 50) {
  const res = await pool.query(
    `SELECT id, user_name AS "userName", text, created_at AS "createdAt"
     FROM chat_messages WHERE match_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [matchId, limit]
  );
  return res.rows.reverse();
}
```

Create `apps/server/src/routes/chat.ts`:
```ts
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
```

- [ ] **Step 4: Run test and commit**

Run: `npm --workspace=apps/server run test -- test/chat.test.ts`
Expected: PASS

```bash
git add apps/server/src/services/rateLimitService.ts apps/server/src/services/chatService.ts apps/server/src/routes/chat.ts apps/server/test/chat.test.ts
git commit -m "feat(chat): add fan chat, Redis sliding-window rate limit (5/10s), and 422 moderation"
```

---

### Task 10: Non-Blocking AI Ball Commentary & Innings Summary (G2)

**Files:**
- Create: `apps/server/src/services/commentaryService.ts`
- Test: `apps/server/test/commentary.test.ts`

**Interfaces:**
- Consumes: `Pool`, `EventBus`, `AIClient`, `BallRow`, `computeScorecard`
- Produces:
  - `generateFallbackCommentary(ball: BallRow): string`
  - `enqueueBallCommentary(pool: Pool, bus: EventBus, matchId: string, ball: BallRow, ai?: AIClient): Promise<void>`
  - `enqueueInningsSummary(pool: Pool, bus: EventBus, matchId: string, cycle: number, innings: number, ai?: AIClient): Promise<void>`

- [ ] **Step 1: Write failing commentary & innings summary tests**

Create `apps/server/test/commentary.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { InMemoryEventBus } from '../src/realtime/eventBus.js';
import { enqueueBallCommentary, enqueueInningsSummary } from '../src/services/commentaryService.js';
import type { BallRow } from '../src/domain/cricketEngine.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';

describe('Commentary & Innings Summary', () => {
  const pool = createPool(dbUrl);
  const bus = new InMemoryEventBus();

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
    await pool.query(`DELETE FROM balls WHERE match_id = 'demo'`);
    await pool.query(
      `INSERT INTO balls (match_id, cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs, striker, non_striker, bowler)
       VALUES ('demo', 1, 1, 1, 1, 1, true, 4, 0, 'none', 4, 'R. Sharma', 'Y. Jaiswal', 'M. Starc')`
    );
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM balls WHERE match_id = 'demo'`);
    await pool.end();
  });

  it('persists 1-line commentary and publishes ball_commentary event', async () => {
    const events: unknown[] = [];
    const unsub = bus.subscribe('demo', (ev) => events.push(ev));

    const ball: BallRow = {
      seq: 1, cycle: 1, innings: 1, over_num: 1, ball_in_over: 1, is_legal: true,
      runs_bat: 4, extras: 0, extra_type: 'none', total_runs: 4,
      is_wicket: false, wicket_kind: null, dismissed_player: null,
      striker: 'R. Sharma', non_striker: 'Y. Jaiswal', bowler: 'M. Starc', commentary: null,
    };

    await enqueueBallCommentary(pool, bus, 'demo', ball);
    unsub();

    const row = await pool.query(`SELECT commentary FROM balls WHERE match_id = 'demo' AND seq = 1`);
    expect(row.rows[0].commentary).toContain('R. Sharma');
    expect(events.some((e) => (e as { type: string }).type === 'ball_commentary')).toBe(true);
  });

  it('publishes 3 grounded highlights at innings end', async () => {
    const events: unknown[] = [];
    const unsub = bus.subscribe('demo', (ev) => events.push(ev));
    await enqueueInningsSummary(pool, bus, 'demo', 1, 1);
    unsub();

    const summary = events.find((e) => (e as { type: string }).type === 'innings_summary') as
      | { highlights: string[] }
      | undefined;
    expect(summary?.highlights).toHaveLength(3);
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `npm --workspace=apps/server run test -- test/commentary.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `apps/server/src/services/commentaryService.ts`**

```ts
import type { Pool } from 'pg';
import { computeScorecard, type BallRow } from '../domain/cricketEngine.js';
import type { EventBus } from '../realtime/eventBus.js';
import type { AIClient } from './aiClient.js';

export function generateFallbackCommentary(b: BallRow): string {
  const overBall = `${b.over_num - 1}.${b.ball_in_over}`;
  if (b.is_wicket) {
    return `${overBall} WICKET! ${b.bowler} removes ${b.dismissed_player ?? b.striker} (${b.wicket_kind ?? 'out'}).`;
  }
  if (b.extra_type === 'wide') return `${overBall} Wide called from ${b.bowler}, ${b.total_runs} extra added.`;
  if (b.extra_type === 'noball') return `${overBall} No-ball! ${b.striker} collects ${b.runs_bat} off the bat.`;
  if (b.runs_bat === 6) return `${overBall} SIX! ${b.striker} launches ${b.bowler} high over the ropes.`;
  if (b.runs_bat === 4) return `${overBall} FOUR! Crisp boundary by ${b.striker} off ${b.bowler}.`;
  if (b.runs_bat === 0) return `${overBall} Dot ball, tight line from ${b.bowler} to ${b.striker}.`;
  return `${overBall} ${b.striker} pushes ${b.bowler} for ${b.runs_bat} run${b.runs_bat > 1 ? 's' : ''}.`;
}

function isHighSignalBall(ball: BallRow): boolean {
  return ball.is_wicket || ball.runs_bat >= 4 || (ball.is_legal && ball.ball_in_over === 6);
}

export async function enqueueBallCommentary(
  pool: Pool,
  bus: EventBus,
  matchId: string,
  ball: BallRow,
  ai?: AIClient
): Promise<void> {
  let commentary = '';
  // Reserve LLM calls for high-signal balls (wickets, 4s, 6s, over-end) to stay well within free-tier RPM/RPD
  if (ai && isHighSignalBall(ball)) {
    const promptData = {
      over: `${ball.over_num - 1}.${ball.ball_in_over}`,
      bowler: ball.bowler,
      striker: ball.striker,
      runsBat: ball.runs_bat,
      extraType: ball.extra_type,
      totalRuns: ball.total_runs,
      isWicket: ball.is_wicket,
      wicketKind: ball.wicket_kind,
    };
    const generated = await ai.generateText(
      'Write exactly ONE crisp cricket commentary sentence (max 20 words) grounded strictly in the provided ball JSON. Never invent player stats, scores, or match context not in the JSON.',
      JSON.stringify(promptData),
      { maxTokens: 60, timeoutMs: 4000 }
    );
    if (generated) commentary = generated.replace(/\s+/g, ' ').trim();
  }

  if (!commentary) {
    commentary = generateFallbackCommentary(ball);
  }

  await pool.query(`UPDATE balls SET commentary = $3 WHERE match_id = $1 AND seq = $2`, [matchId, ball.seq, commentary]);
  await bus.publish(matchId, { type: 'ball_commentary', matchId, seq: ball.seq, commentary });
}

export async function enqueueInningsSummary(
  pool: Pool,
  bus: EventBus,
  matchId: string,
  cycle: number,
  innings: number,
  ai?: AIClient
): Promise<void> {
  const matchRes = await pool.query<{ overs_limit: number }>(`SELECT overs_limit FROM matches WHERE id = $1`, [matchId]);
  const oversLimit = matchRes.rows[0]?.overs_limit ?? 5;
  const ballsRes = await pool.query<BallRow>(
    `SELECT cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs,
            is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler, commentary
     FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
    [matchId, cycle]
  );
  const scorecard = computeScorecard(ballsRes.rows, oversLimit, innings, null);
  const inn = innings === 2 ? scorecard.innings2 : scorecard.innings1;
  const topBatter = [...inn.batting].sort((a, b) => b.runs - a.runs)[0];
  const topBowler = [...inn.bowling].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];

  let highlights: string[] = [];
  if (ai) {
    const raw = await ai.generateText(
      'Return ONLY JSON {"highlights": [string, string, string]} summarizing this cricket innings in 3 short grounded bullets using ONLY numbers present in the JSON.',
      JSON.stringify({
        innings,
        runs: inn.runs,
        wickets: inn.wickets,
        overs: inn.overs,
        runRate: inn.runRate,
        topBatter,
        topBowler,
      }),
      { json: true, maxTokens: 180, timeoutMs: 5000 }
    );
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { highlights?: unknown };
        if (Array.isArray(parsed.highlights) && parsed.highlights.length >= 3) {
          highlights = parsed.highlights.slice(0, 3).map((h) => String(h));
        }
      } catch {
        highlights = [];
      }
    }
  }

  if (highlights.length < 3) {
    highlights = [
      `Innings ${innings} closed at ${inn.runs}/${inn.wickets} in ${inn.overs} overs (RR ${inn.runRate}).`,
      topBatter ? `Top scorer: ${topBatter.name} with ${topBatter.runs} off ${topBatter.balls} balls.` : 'No batting records yet.',
      topBowler ? `Pick of the bowlers: ${topBowler.name} (${topBowler.wickets}/${topBowler.runs} in ${topBowler.overs} overs).` : 'No bowling records yet.',
    ];
  }

  await bus.publish(matchId, { type: 'innings_summary', matchId, innings, highlights });
}
```

- [ ] **Step 4: Run test and commit**

Run: `npm --workspace=apps/server run test -- test/commentary.test.ts`
Expected: PASS

```bash
git add apps/server/src/services/commentaryService.ts apps/server/test/commentary.test.ts
git commit -m "feat(ai): add non-blocking ball commentary and 3-highlight innings summary"
```

---

### Task 11: Grounded "Ask the Match" Stats Engine & Refusal Guardrails

**Files:**
- Create: `apps/server/src/services/askService.ts`
- Create: `apps/server/src/routes/ask.ts`
- Test: `apps/server/test/ask.test.ts`

**Interfaces:**
- Consumes: `Pool`, `computeScorecard`, `AIClient`
- Produces:
  - `buildMatchSnapshot(pool: Pool, matchId: string)`
  - `answerMatchQuestion(pool: Pool, matchId: string, question: string, ai?: AIClient): Promise<{ answer: string; grounded: boolean }>`
  - `createAskRouter(pool: Pool, ai?: AIClient): Router`

- [ ] **Step 1: Write failing Ask the Match grounding & refusal tests**

Create `apps/server/test/ask.test.ts`:
```ts
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { InMemoryEventBus } from '../src/realtime/eventBus.js';
import { createApp } from '../src/app.js';
import { createAskRouter } from '../src/routes/ask.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';
const SECRET = 'test-secret-123456';

describe('Ask the match grounding & refusal', () => {
  const pool = createPool(dbUrl);
  const bus = new InMemoryEventBus();
  const app = createApp({
    pool,
    bus,
    jwtSecret: SECRET,
    extraRouters: (a) => a.use('/api/matches', createAskRouter(pool)),
  });

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
    await pool.query(`DELETE FROM balls WHERE match_id = 'demo'`);
    await pool.query(
      `INSERT INTO balls (match_id, cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs, striker, non_striker, bowler)
       VALUES
       ('demo', 1, 1, 1, 1, 1, true, 6, 0, 'none', 6, 'R. Sharma', 'Y. Jaiswal', 'M. Starc'),
       ('demo', 1, 2, 1, 1, 2, true, 2, 0, 'none', 2, 'R. Sharma', 'Y. Jaiswal', 'M. Starc')`
    );
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM balls WHERE match_id = 'demo'`);
    await pool.end();
  });

  it('answers top scorer accurately from stored DB data and refuses unavailable facts', async () => {
    const topRes = await request(app).post('/api/matches/demo/ask').send({ question: 'Who is the top scorer?' });
    expect(topRes.status).toBe(200);
    expect(topRes.body.answer).toContain('R. Sharma');
    expect(topRes.body.answer).toContain('8');

    const refuseRes = await request(app)
      .post('/api/matches/demo/ask')
      .send({ question: 'What is the stadium weather temperature right now?' });
    expect(refuseRes.status).toBe(200);
    expect(refuseRes.body.answer.toLowerCase()).toMatch(/not available|cannot answer|recorded match data/);
  });

  it('rejects hallucinated LLM numbers not present in verified match snapshot', async () => {
    const hallucinatingAi = {
      async generateText() {
        return 'R. Sharma has scored 142 runs off 55 balls at a strike rate of 258.18.';
      },
    };
    const guardedApp = createApp({
      pool,
      bus,
      jwtSecret: SECRET,
      extraRouters: (a) => a.use('/api/matches', createAskRouter(pool, hallucinatingAi)),
    });
    const res = await request(guardedApp).post('/api/matches/demo/ask').send({ question: 'Who is the top scorer?' });
    expect(res.status).toBe(200);
    // Must fall back to verified DB stats (8 runs), never return invented 142
    expect(res.body.answer).toContain('8');
    expect(res.body.answer).not.toContain('142');
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `npm --workspace=apps/server run test -- test/ask.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `askService.ts` and `routes/ask.ts`**

Create `apps/server/src/services/askService.ts`:
```ts
import type { Pool } from 'pg';
import { computeScorecard, type BallRow } from '../domain/cricketEngine.js';
import type { AIClient } from './aiClient.js';

export async function buildMatchSnapshot(pool: Pool, matchId: string) {
  const matchRes = await pool.query(`SELECT * FROM matches WHERE id = $1`, [matchId]);
  if (matchRes.rows.length === 0) return null;
  const m = matchRes.rows[0];

  const ballsRes = await pool.query<BallRow>(
    `SELECT cycle, seq, innings, over_num, ball_in_over, is_legal, runs_bat, extras, extra_type, total_runs,
            is_wicket, wicket_kind, dismissed_player, striker, non_striker, bowler, commentary
     FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
    [matchId, m.current_cycle]
  );

  const scorecard = computeScorecard(ballsRes.rows, m.overs_limit, m.current_innings, m.target_runs);
  const allBatters = [...scorecard.innings1.batting, ...scorecard.innings2.batting];
  const allBowlers = [...scorecard.innings1.bowling, ...scorecard.innings2.bowling];
  const topScorer = [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] ?? null;
  const topBowler = [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] ?? null;

  return {
    match: { id: m.id, title: m.title, teamA: m.team_a, teamB: m.team_b, oversLimit: m.overs_limit },
    scorecard,
    topScorer,
    topBowler,
    totalBallsRecorded: ballsRes.rows.length,
  };
}

function deterministicAnswer(
  question: string,
  snapshot: NonNullable<Awaited<ReturnType<typeof buildMatchSnapshot>>>
): string {
  const q = question.toLowerCase();
  const activeInn =
    snapshot.scorecard.currentInnings === 2 ? snapshot.scorecard.innings2 : snapshot.scorecard.innings1;

  if (snapshot.totalBallsRecorded === 0) {
    return 'No balls have been bowled in the current match cycle yet, so match statistics are not available.';
  }
  if (/(weather|temperature|pitch report|umpire|crowd|salary|career|2023|world cup|who will win)/i.test(q)) {
    return 'I cannot answer that from the recorded match data—only live ball-by-ball match statistics are available.';
  }
  if (/top\s*scorer|most\s*runs|highest\s*score/i.test(q) && snapshot.topScorer) {
    const b = snapshot.topScorer;
    return `Top scorer is ${b.name} with ${b.runs} runs off ${b.balls} balls (${b.fours}x4, ${b.sixes}x6).`;
  }
  if (/top\s*bowler|most\s*wickets|best\s*bowler/i.test(q) && snapshot.topBowler) {
    const bw = snapshot.topBowler;
    return `Leading bowler is ${bw.name} with ${bw.wickets} wicket(s) for ${bw.runs} runs in ${bw.overs} overs.`;
  }
  if (/score|run\s*rate|overs|wickets/i.test(q)) {
    return `Current score (Innings ${activeInn.innings}): ${activeInn.runs}/${activeInn.wickets} in ${activeInn.overs} overs (Run Rate ${activeInn.runRate}).`;
  }
  return 'I cannot answer that reliably from the recorded match data. Try asking about the current score, overs, run rate, top scorer, or leading bowler.';
}

function isGroundedAnswer(
  reply: string,
  snapshot: NonNullable<Awaited<ReturnType<typeof buildMatchSnapshot>>>
): boolean {
  const snapshotJson = JSON.stringify(snapshot);
  const allowedNumbers = new Set(snapshotJson.match(/\d+(?:\.\d+)?/g) ?? []);
  // Allow common structural cricket numbers (1, 2, 4, 6) only if needed, otherwise check every cited number
  const citedNumbers = reply.match(/\b\d+(?:\.\d+)?\b/g) ?? [];
  for (const num of citedNumbers) {
    if (!allowedNumbers.has(num) && !['1', '2', '4', '6'].includes(num)) {
      return false;
    }
  }
  return true;
}

export async function answerMatchQuestion(
  pool: Pool,
  matchId: string,
  question: string,
  ai?: AIClient
): Promise<{ answer: string; grounded: boolean }> {
  const snapshot = await buildMatchSnapshot(pool, matchId);
  if (!snapshot) {
    return { answer: 'Match not found.', grounded: false };
  }

  if (ai && snapshot.totalBallsRecorded > 0) {
    const systemPrompt = [
      'You are Krikbuzz AI Analyst. Answer the user question using ONLY the JSON match data provided below.',
      'STRICT RULES:',
      '1. Never invent, extrapolate, or guess any number, player, or event not explicitly present in the JSON.',
      '2. If the JSON does not contain enough information to answer (e.g., weather, umpires, historical career stats, future predictions), reply: "I cannot answer that from the recorded match data."',
      '3. Keep the answer concise (1-3 sentences).',
    ].join('\n');

    const llmReply = await ai.generateText(
      systemPrompt,
      `MATCH_DATA:\n${JSON.stringify(snapshot)}\n\nQUESTION: ${question}`,
      { maxTokens: 160, timeoutMs: 5000 }
    );
    if (llmReply && isGroundedAnswer(llmReply, snapshot)) {
      return { answer: llmReply, grounded: true };
    }
  }

  return { answer: deterministicAnswer(question, snapshot), grounded: true };
}
```

Create `apps/server/src/routes/ask.ts`:
```ts
import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import type { AIClient } from '../services/aiClient.js';
import { answerMatchQuestion } from '../services/askService.js';

const askSchema = z.object({
  question: z.string().trim().min(2).max(300),
});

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
```

- [ ] **Step 4: Run test and commit**

Run: `npm --workspace=apps/server run test -- test/ask.test.ts`
Expected: PASS

```bash
git add apps/server/src/services/askService.ts apps/server/src/routes/ask.ts apps/server/test/ask.test.ts
git commit -m "feat(ai): add grounded Ask the match stats snapshot and refusal guardrails"
```

---

### Task 12: Multi-Instance Redis Pub/Sub EventBus (G1) & Web Push Service (B2)

**Files:**
- Create: `apps/server/src/realtime/redisEventBus.ts`
- Create: `apps/server/src/services/pushService.ts`
- Create: `apps/server/src/routes/push.ts`
- Test: `apps/server/test/redisEventBus.test.ts`

**Interfaces:**
- Consumes: `Redis` (`ioredis`), `Pool`, `web-push`
- Produces:
  - `RedisEventBus` implementing `EventBus`
  - `configurePush(cfg)` + `saveSubscription(pool, sub, userId?)` + `notifyWicketSubscribers(pool, matchId, ball)`
  - `createPushRouter(pool, publicKey, jwtSecret)`

- [ ] **Step 1: Write failing cross-instance Redis Pub/Sub test**

Create `apps/server/test/redisEventBus.test.ts`:
```ts
import { afterAll, describe, expect, it } from 'vitest';
import { RedisEventBus } from '../src/realtime/redisEventBus.js';

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';

describe('RedisEventBus cross-instance Pub/Sub', () => {
  const busA = new RedisEventBus(redisUrl);
  const busB = new RedisEventBus(redisUrl);

  afterAll(async () => {
    await busA.close();
    await busB.close();
  });

  it('delivers events published on instance A to subscribers on instance B', async () => {
    await busB.ready();
    const received = new Promise<number>((resolve) => {
      busB.subscribe('demo', (ev) => {
        if (ev.type === 'ball') resolve(ev.seq);
      });
    });

    // Small settle delay for Redis psubscribe
    await new Promise((r) => setTimeout(r, 100));
    await busA.publish('demo', { type: 'ball', matchId: 'demo', seq: 99, ball: { seq: 99 } as never });
    expect(await received).toBe(99);
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `npm --workspace=apps/server run test -- test/redisEventBus.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `redisEventBus.ts`, `pushService.ts`, and `routes/push.ts`**

Create `apps/server/src/realtime/redisEventBus.ts`:
```ts
import { EventEmitter } from 'node:events';
import { Redis } from 'ioredis';
import type { EventBus, MatchEvent } from './eventBus.js';

export class RedisEventBus implements EventBus {
  private pub: Redis;
  private sub: Redis;
  private emitter = new EventEmitter();
  private readyPromise: Promise<void>;

  constructor(redisUrl: string) {
    this.pub = new Redis(redisUrl);
    this.sub = new Redis(redisUrl);
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.sub.psubscribe('match:*:events', (err) => {
        if (err) reject(err);
        else resolve();
      });
    });

    this.sub.on('pmessage', (_pattern, channel, raw) => {
      try {
        const event = JSON.parse(raw) as MatchEvent;
        this.emitter.emit(channel, event);
      } catch {
        // Ignore malformed message
      }
    });
  }

  async ready(): Promise<void> {
    await this.readyPromise;
  }

  async publish(matchId: string, event: MatchEvent): Promise<void> {
    await this.pub.publish(`match:${matchId}:events`, JSON.stringify(event));
  }

  subscribe(matchId: string, handler: (event: MatchEvent) => void): () => void {
    const channel = `match:${matchId}:events`;
    this.emitter.on(channel, handler);
    return () => this.emitter.off(channel, handler);
  }

  async close(): Promise<void> {
    this.emitter.removeAllListeners();
    await Promise.all([this.pub.quit(), this.sub.quit()]);
  }
}
```

Create `apps/server/src/services/pushService.ts`:
```ts
import crypto from 'node:crypto';
import type { Pool } from 'pg';
import webpush from 'web-push';
import type { BallRow } from '../domain/cricketEngine.js';

let configured = false;

export function configureWebPush(cfg: { publicKey: string; privateKey: string; subject: string }) {
  if (cfg.publicKey && cfg.privateKey) {
    webpush.setVapidDetails(cfg.subject, cfg.publicKey, cfg.privateKey);
    configured = true;
  }
}

export async function savePushSubscription(
  pool: Pool,
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  userId?: string
) {
  await pool.query(
    `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, user_id = COALESCE(EXCLUDED.user_id, push_subscriptions.user_id)`,
    [crypto.randomUUID(), userId ?? null, sub.endpoint, sub.keys.p256dh, sub.keys.auth]
  );
}

export async function notifyWicketSubscribers(pool: Pool, matchId: string, ball: BallRow): Promise<void> {
  if (!configured || !ball.is_wicket) return;
  const subs = await pool.query<{ endpoint: string; p256dh: string; auth: string }>(
    `SELECT endpoint, p256dh, auth FROM push_subscriptions`
  );
  const payload = JSON.stringify({
    title: `WICKET! ${ball.dismissed_player ?? ball.striker} OUT`,
    body: `${ball.bowler} strikes (${ball.wicket_kind ?? 'out'}) in ${matchId.toUpperCase()}`,
    url: '/',
  });

  await Promise.allSettled(
    subs.rows.map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
      } catch (err: unknown) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          await pool.query(`DELETE FROM push_subscriptions WHERE endpoint = $1`, [s.endpoint]);
        }
      }
    })
  );
}
```

Create `apps/server/src/routes/push.ts`:
```ts
import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { optionalAuth } from '../middleware/auth.js';
import { savePushSubscription } from '../services/pushService.js';

const subSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
});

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
      await savePushSubscription(pool, parsed.data, req.user?.id);
      res.status(201).json({ ok: true });
    })
  );

  return router;
}
```

- [ ] **Step 4: Run test and commit**

Run: `npm --workspace=apps/server run test -- test/redisEventBus.test.ts`
Expected: PASS

```bash
git add apps/server/src/realtime/redisEventBus.ts apps/server/src/services/pushService.ts apps/server/src/routes/push.ts apps/server/test/redisEventBus.test.ts
git commit -m "feat(scale): add Redis Pub/Sub event bus (G1) and Web Push wicket service (B2)"
```

---

### Task 13: Server & Demo Simulator Entrypoints (`server.ts`, `simulator.ts`)

**Files:**
- Create: `apps/server/src/server.ts`
- Create: `apps/server/src/simulator.ts`
- Test: `apps/server/test/simulator.test.ts`

**Interfaces:**
- Consumes: `loadConfig`, `createPool`, `runMigrationsAndSeed`, `RedisEventBus`, `createRedisRateLimiter`, `createAIClient`, `attachWebSocketHub`, `emitBall`, `scoreCompletedOver`, `enqueueBallCommentary`, `enqueueInningsSummary`, `configureWebPush`, `notifyWicketSubscribers`
- Produces: runnable `node dist/server.js` and `node dist/simulator.js`

- [ ] **Step 1: Write simulator cycle smoke test**

Create `apps/server/test/simulator.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool.js';
import { runMigrationsAndSeed } from '../src/db/migrate.js';
import { InMemoryEventBus } from '../src/realtime/eventBus.js';
import { emitBall } from '../src/services/ballService.js';

const dbUrl = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';

describe('Simulator continuous loop', () => {
  const pool = createPool(dbUrl);
  const bus = new InMemoryEventBus();

  beforeAll(async () => {
    await runMigrationsAndSeed(pool);
    await pool.query(`DELETE FROM balls WHERE match_id = 'demo'`);
    await pool.query(`UPDATE matches SET current_cycle = 1, current_innings = 1, target_runs = NULL, next_seq = 0 WHERE id = 'demo'`);
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM balls WHERE match_id = 'demo'`);
    await pool.query(`UPDATE matches SET current_cycle = 1, current_innings = 1, target_runs = NULL, next_seq = 0 WHERE id = 'demo'`);
    await pool.end();
  });

  it('increments seq monotonically across cycle rollover', async () => {
    // 5 overs * 6 balls = 30 balls per innings -> simulate 2 full innings using 10 wickets per innings
    let lastSeq = 0;
    for (let i = 0; i < 21; i++) {
      const res = await emitBall(pool, bus, 'demo', { isWicket: true, wicketKind: 'bowled' });
      expect(res.ball.seq).toBe(lastSeq + 1);
      lastSeq = res.ball.seq;
    }
    const m = await pool.query(`SELECT current_cycle, current_innings, next_seq FROM matches WHERE id = 'demo'`);
    expect(m.rows[0].current_cycle).toBe(2);
    expect(m.rows[0].current_innings).toBe(1);
    expect(m.rows[0].next_seq).toBe(21);
  });
});
```

- [ ] **Step 2: Run test to verify pass/fail**

Run: `npm --workspace=apps/server run test -- test/simulator.test.ts`
Expected: PASS (using `emitBall` already built!)

- [ ] **Step 3: Implement `apps/server/src/server.ts` and `apps/server/src/simulator.ts`**

Create `apps/server/src/server.ts`:
```ts
import http from 'node:http';
import { Redis } from 'ioredis';
import { loadConfig } from './config.js';
import { createPool } from './db/pool.js';
import { runMigrationsAndSeed } from './db/migrate.js';
import { RedisEventBus } from './realtime/redisEventBus.js';
import { attachWebSocketHub } from './realtime/wsHub.js';
import { createApp } from './app.js';
import { createAIClient } from './services/aiClient.js';
import { createRedisRateLimiter } from './services/rateLimitService.js';
import { createPredictionsRouter, } from './routes/predictions.js';
import { scoreCompletedOver } from './services/predictionService.js';
import { createChatRouter } from './routes/chat.js';
import { createAskRouter } from './routes/ask.js';
import { createPushRouter } from './routes/push.js';
import { enqueueBallCommentary, enqueueInningsSummary } from './services/commentaryService.js';
import { configureWebPush, notifyWicketSubscribers } from './services/pushService.js';

async function main() {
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

  const shutdown = async () => {
    hub.close();
    server.close();
    await bus.close();
    await redisClient.quit();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
```

Create `apps/server/src/simulator.ts`:
```ts
import { loadConfig } from './config.js';
import { createPool } from './db/pool.js';
import { runMigrationsAndSeed } from './db/migrate.js';
import { RedisEventBus } from './realtime/redisEventBus.js';
import { createAIClient } from './services/aiClient.js';
import { emitBall } from './services/ballService.js';
import { scoreCompletedOver } from './services/predictionService.js';
import { enqueueBallCommentary, enqueueInningsSummary } from './services/commentaryService.js';
import { configureWebPush, notifyWicketSubscribers } from './services/pushService.js';

async function main() {
  const cfg = loadConfig();
  const pool = createPool(cfg.databaseUrl);
  await runMigrationsAndSeed(pool);

  const bus = new RedisEventBus(cfg.redisUrl);
  await bus.ready();
  const ai = createAIClient(cfg);
  configureWebPush({ publicKey: cfg.vapidPublicKey, privateKey: cfg.vapidPrivateKey, subject: cfg.vapidSubject });

  console.log(`[simulator] Starting demo match loop every ${cfg.simIntervalMs}ms`);

  let running = true;
  const tick = async () => {
    if (!running) return;
    try {
      await emitBall(pool, bus, 'demo', undefined, {
        onOverCompleted: (matchId, cycle, innings, overNum) =>
          scoreCompletedOver(pool, bus, matchId, cycle, innings, overNum),
        onBallCreated: (matchId, ball) => {
          void enqueueBallCommentary(pool, bus, matchId, ball, ai).catch(console.error);
          void notifyWicketSubscribers(pool, matchId, ball).catch(console.error);
        },
        onInningsCompleted: (matchId, cycle, innings) => {
          void enqueueInningsSummary(pool, bus, matchId, cycle, innings, ai).catch(console.error);
        },
      });
    } catch (err) {
      console.error('[simulator] tick error:', err);
    }
  };

  await tick();
  const timer = setInterval(() => void tick(), cfg.simIntervalMs);

  const shutdown = async () => {
    running = false;
    clearInterval(timer);
    await bus.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
```

- [ ] **Step 4: Run full server test suite and build**

Run: `npm --workspace=apps/server run test && npm --workspace=apps/server run build`
Expected: PASS all tests, zero TypeScript compile errors

```bash
git add apps/server/src/server.ts apps/server/src/simulator.ts apps/server/test/simulator.test.ts
git commit -m "feat(sim): add server and always-live demo simulator entrypoints"
```


---

### Task 14: Frontend Vite React Shell, Types, API Client & Offline Cache

**Files:**
- Create: `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/vite.config.ts`, `apps/web/index.html`
- Create: `apps/web/src/index.css`, `apps/web/src/types.ts`, `apps/web/src/api/client.ts`

**Interfaces:**
- Produces: typed `api` client (`signup`, `login`, `getMatches`, `getBalls`, `placePrediction`, `getLeaderboard`, `getChat`, `postChat`, `askMatch`, `simulateBall`, `getVapidKey`, `subscribePush`, `loadCachedMatchSnapshot`, `saveCachedMatchSnapshot`).

- [ ] **Step 1: Create `apps/web` configuration files**

Create `apps/web/package.json`:
```json
{
  "name": "@krikbuzz/web",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc -b && vite build",
    "preview": "vite preview"
  },
  "dependencies": {
    "lucide-react": "^0.468.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  },
  "devDependencies": {
    "@tailwindcss/vite": "^4.0.0",
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "@vitejs/plugin-react": "^4.3.4",
    "tailwindcss": "^4.0.0",
    "typescript": "^5.7.2",
    "vite": "^6.0.5",
    "vite-plugin-pwa": "^0.21.1"
  }
}
```

Create `apps/web/tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "useDefineForClassFields": true,
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "skipLibCheck": true,
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "isolatedModules": true,
    "noEmit": true,
    "jsx": "react-jsx",
    "strict": true
  },
  "include": ["src"]
}
```

Create `apps/web/index.html`:
```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#09111a" />
    <title>Krikbuzz Live — Real-Time Match Centre</title>
  </head>
  <body class="bg-[#09111a] text-slate-100 antialiased">
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

Create `apps/web/src/index.css`:
```css
@import "tailwindcss";

:root {
  color-scheme: dark;
}
```

- [ ] **Step 2: Create `apps/web/src/types.ts` and `apps/web/src/api/client.ts`**

Create `apps/web/src/types.ts`:
```ts
export interface User {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
}

export interface Ball {
  seq: number;
  cycle: number;
  innings: 1 | 2;
  over_num: number;
  ball_in_over: number;
  is_legal: boolean;
  runs_bat: number;
  extras: number;
  extra_type: 'none' | 'wide' | 'noball' | 'bye' | 'legbye';
  total_runs: number;
  is_wicket: boolean;
  wicket_kind: string | null;
  dismissed_player: string | null;
  striker: string;
  non_striker: string;
  bowler: string;
  commentary: string | null;
}

export interface BattingEntry {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
  dismissal: string | null;
}

export interface BowlingEntry {
  name: string;
  legalBalls: number;
  overs: string;
  runs: number;
  wickets: number;
  economy: number;
}

export interface InningsSummary {
  innings: 1 | 2;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  batting: BattingEntry[];
  bowling: BowlingEntry[];
  fallOfWickets: Array<{ wicket: number; score: number; over: string; batter: string }>;
  recentBalls: Array<{ seq: number; label: string; isWicket: boolean; isBoundary: boolean }>;
}

export interface MatchDTO {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  oversLimit: number;
  status: 'live' | 'completed';
  currentCycle: number;
  currentInnings: 1 | 2;
  targetRuns: number | null;
  nextSeq: number;
  scorecard: {
    currentInnings: 1 | 2;
    targetRuns: number | null;
    nextPredictableOver: number;
    innings1: InningsSummary;
    innings2: InningsSummary;
    resultText: string | null;
  };
}

export interface LeaderboardEntry {
  userId: string;
  name: string;
  points: number;
  exactHits: number;
}

export interface ChatMessage {
  id: string;
  userName: string;
  text: string;
  createdAt: string;
}
```

Create `apps/web/src/api/client.ts`:
```ts
import type { Ball, ChatMessage, LeaderboardEntry, MatchDTO, User } from '../types';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const CACHE_KEY = 'krikbuzz:offline:match_snapshot:v1';

export const OFFLINE_STALE_MS = 15 * 60 * 1000;

export function saveCachedMatchSnapshot(match: MatchDTO, balls: Ball[]) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ match, balls: balls.slice(-60), savedAt: Date.now() }));
  } catch {
    // Ignore quota errors
  }
}

export function loadCachedMatchSnapshot(): { match: MatchDTO; balls: Ball[]; savedAt: number; isStale: boolean } | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { match: MatchDTO; balls: Ball[]; savedAt: number };
    return { ...parsed, isStale: Date.now() - parsed.savedAt > OFFLINE_STALE_MS };
  } catch {
    return null;
  }
}

async function requestJson<T>(path: string, init: RequestInit = {}, token?: string | null): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(path, { ...init, headers, credentials: 'include' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  signup: (email: string, password: string, name: string) =>
    requestJson<{ token: string; user: User }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password, name }),
    }),
  login: (email: string, password: string) =>
    requestJson<{ token: string; user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  demoFanLogin: () => requestJson<{ token: string; user: User }>('/api/auth/demo-fan', { method: 'POST' }),
  logout: () => requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  me: () => requestJson<{ user: User }>('/api/auth/me'),
  getMatches: () => requestJson<{ matches: MatchDTO[] }>('/api/matches'),
  getBalls: (matchId: string, since = 0) =>
    requestJson<{ balls: Ball[] }>(`/api/matches/${matchId}/balls?since=${since}`),
  placePrediction: (matchId: string, innings: number, over: number, bucket: '0-5' | '6-10' | '11+', token?: string | null) =>
    requestJson<{ prediction: unknown }>(
      `/api/matches/${matchId}/predictions`,
      { method: 'POST', body: JSON.stringify({ innings, over, bucket }) },
      token
    ),
  getLeaderboard: (matchId: string) =>
    requestJson<{ leaderboard: LeaderboardEntry[] }>(`/api/matches/${matchId}/leaderboard`),
  getChat: (matchId: string) =>
    requestJson<{ messages: ChatMessage[] }>(`/api/matches/${matchId}/chat`),
  postChat: (matchId: string, text: string, token?: string | null) =>
    requestJson<{ message: ChatMessage }>(
      `/api/matches/${matchId}/chat`,
      { method: 'POST', body: JSON.stringify({ text }) },
      token
    ),
  askMatch: (matchId: string, question: string) =>
    requestJson<{ answer: string; grounded: boolean }>(`/api/matches/${matchId}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question }),
    }),
  simulateBall: (matchId: string, token?: string | null, body: Record<string, unknown> = {}) =>
    requestJson<{ ball: Ball }>(`/api/matches/${matchId}/simulate`, { method: 'POST', body: JSON.stringify(body) }, token),
  getVapidKey: () => requestJson<{ publicKey: string }>('/api/push/public-key'),
  subscribePush: (subscription: PushSubscriptionJSON, token?: string | null) =>
    requestJson<{ ok: boolean }>('/api/push/subscribe', { method: 'POST', body: JSON.stringify(subscription) }, token),
};
```

Create initial `apps/web/vite.config.ts` (PWA manifest added in Task 19):
```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/api': 'http://localhost:4000',
      '/ws': { target: 'ws://localhost:4000', ws: true },
    },
  },
});
```

- [ ] **Step 3: Install web dependencies and verify typecheck**

Run: `npm install && npm --workspace=apps/web exec tsc -- -b`
Expected: PASS (no errors once `src/main.tsx` or `App.tsx` exists; or test after Task 15)

```bash
git add apps/web/
git commit -m "feat(web): scaffold Vite React Tailwind v4 app, types, and API client"
```

---

### Task 15: WebSocket Reconnect Hook (`useMatchSocket.ts`)

**Files:**
- Create: `apps/web/src/hooks/useMatchSocket.ts`

**Interfaces:**
- Consumes: `api`, `Ball`, `MatchDTO`, `LeaderboardEntry`, `ChatMessage`
- Produces: `useMatchSocket(matchId: string)` returning `{ match, balls, leaderboard, chat, inningsSummary, connectionState, isOfflineCache, reload }`

- [ ] **Step 1: Implement `apps/web/src/hooks/useMatchSocket.ts`**

```ts
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, loadCachedMatchSnapshot, saveCachedMatchSnapshot } from '../api/client';
import type { Ball, ChatMessage, LeaderboardEntry, MatchDTO } from '../types';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'offline';

export function useMatchSocket(matchId: string) {
  const [match, setMatch] = useState<MatchDTO | null>(null);
  const [balls, setBalls] = useState<Ball[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [inningsSummary, setInningsSummary] = useState<{ innings: number; highlights: string[] } | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [offlineMeta, setOfflineMeta] = useState<{ savedAt: number; isStale: boolean } | null>(null);

  const lastSeqRef = useRef(0);
  const activeCycleRef = useRef<number | null>(null);
  const gapFetchInFlightRef = useRef(false);

  const mergeBallsSorted = useCallback((existing: Ball[], incoming: Ball[]) => {
    const map = new Map<number, Ball>();
    for (const b of existing) map.set(b.seq, b);
    for (const b of incoming) map.set(b.seq, b);
    const all = Array.from(map.values()).sort((a, b) => a.seq - b.seq);
    const latestCycle = all[all.length - 1]?.cycle ?? activeCycleRef.current;
    activeCycleRef.current = latestCycle;
    const filtered = latestCycle !== null ? all.filter((b) => b.cycle === latestCycle) : all;
    if (all.length > 0) {
      lastSeqRef.current = Math.max(lastSeqRef.current, all[all.length - 1].seq);
    }
    return filtered;
  }, []);

  const refreshSnapshots = useCallback(async () => {
    try {
      const [mRes, lbRes, chRes] = await Promise.all([
        api.getMatches(),
        api.getLeaderboard(matchId),
        api.getChat(matchId),
      ]);
      const found = mRes.matches.find((m) => m.id === matchId) ?? null;
      if (found) {
        setMatch(found);
        activeCycleRef.current = found.currentCycle;
      }
      setLeaderboard(lbRes.leaderboard);
      setChat(chRes.messages);
      setOfflineMeta(null);
    } catch {
      const cached = loadCachedMatchSnapshot();
      if (cached && cached.match.id === matchId) {
        setMatch(cached.match);
        setBalls(cached.balls);
        setOfflineMeta({ savedAt: cached.savedAt, isStale: cached.isStale });
        setConnectionState('offline');
      }
    }
  }, [matchId]);

  const recoverSequenceGap = useCallback(
    async (fromSeq: number) => {
      if (gapFetchInFlightRef.current) return;
      gapFetchInFlightRef.current = true;
      try {
        const [{ balls: missed }, matchesRes] = await Promise.all([
          api.getBalls(matchId, fromSeq),
          api.getMatches(),
        ]);
        if (missed.length > 0) {
          setBalls((prev) => mergeBallsSorted(prev, missed));
        }
        const m = matchesRes.matches.find((x) => x.id === matchId);
        if (m) setMatch(m);
      } catch {
        // Will retry on next reconnect
      } finally {
        gapFetchInFlightRef.current = false;
      }
    },
    [matchId, mergeBallsSorted]
  );

  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    void refreshSnapshots();

    const connect = () => {
      if (closed) return;
      if (!navigator.onLine) {
        setConnectionState('offline');
        retryTimer = setTimeout(connect, 3000);
        return;
      }

      setConnectionState(attempt === 0 ? 'connecting' : 'reconnecting');
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${lastSeqRef.current}`;
      ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        const wasReconnect = attempt > 0;
        attempt = 0;
        setConnectionState('live');
        setOfflineMeta(null);
        // Immediately sync scorecard on reconnect without waiting for the next ball
        if (wasReconnect) {
          void refreshSnapshots();
        }
      };

      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'ball') {
          const ball = msg as Ball & { type: string; scorecard?: MatchDTO['scorecard'] };
          if (ball.seq <= lastSeqRef.current) return;

          // Detect sequence gap caused by transient Redis Pub/Sub loss and recover via HTTP
          if (lastSeqRef.current > 0 && ball.seq > lastSeqRef.current + 1) {
            const gapStart = lastSeqRef.current;
            setBalls((prev) => mergeBallsSorted(prev, [ball]));
            void recoverSequenceGap(gapStart);
          } else {
            lastSeqRef.current = ball.seq;
            setBalls((prev) => mergeBallsSorted(prev, [ball]));
          }

          if (ball.scorecard) {
            const sc = ball.scorecard;
            setMatch((prev) =>
              prev
                ? {
                    ...prev,
                    currentCycle: ball.cycle,
                    currentInnings: sc.currentInnings,
                    targetRuns: sc.targetRuns,
                    nextSeq: ball.seq,
                    scorecard: sc,
                  }
                : prev
            );
          }
        } else if (msg.type === 'ball_commentary') {
          setBalls((prev) =>
            prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b))
          );
        } else if (msg.type === 'chat_message') {
          setChat((prev) => (prev.some((c) => c.id === msg.message.id) ? prev : [...prev.slice(-49), msg.message]));
        } else if (msg.type === 'leaderboard_update') {
          setLeaderboard(msg.leaderboard);
        } else if (msg.type === 'innings_summary') {
          setInningsSummary({ innings: msg.innings, highlights: msg.highlights });
        }
      };

      ws.onclose = () => {
        if (closed) return;
        attempt += 1;
        const delay = Math.min(8000, 500 * Math.pow(2, attempt));
        setConnectionState(navigator.onLine ? 'reconnecting' : 'offline');
        retryTimer = setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      ws?.close();
    };
  }, [matchId, mergeBallsSorted, recoverSequenceGap, refreshSnapshots]);

  useEffect(() => {
    if (match && offlineMeta === null) {
      saveCachedMatchSnapshot(match, balls);
    }
  }, [match, balls, offlineMeta]);

  return {
    match,
    balls,
    leaderboard,
    chat,
    inningsSummary,
    connectionState,
    offlineMeta,
    isOfflineCache: offlineMeta !== null,
    reload: refreshSnapshots,
  };
}
```

- [ ] **Step 2: Commit**

```bash
git add apps/web/src/hooks/useMatchSocket.ts
git commit -m "feat(web): add useMatchSocket hook with seq tracking and backoff reconnect"
```

---

### Task 16: Scoreboard Header, Auth Modal & Live Feed Components

**Files:**
- Create: `apps/web/src/components/ScoreboardHeader.tsx`
- Create: `apps/web/src/components/AuthModal.tsx`
- Create: `apps/web/src/components/LiveFeedTab.tsx`

- [ ] **Step 1: Implement `ScoreboardHeader.tsx`, `AuthModal.tsx`, and `LiveFeedTab.tsx`**

Create `apps/web/src/components/ScoreboardHeader.tsx`:
```tsx
import { Radio, WifiOff } from 'lucide-react';
import type { ConnectionState } from '../hooks/useMatchSocket';
import type { MatchDTO } from '../types';

export function ScoreboardHeader({
  match,
  connectionState,
  offlineMeta,
}: {
  match: MatchDTO | null;
  connectionState: ConnectionState;
  offlineMeta: { savedAt: number; isStale: boolean } | null;
}) {
  if (!match) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 animate-pulse">
        <div className="h-4 w-40 rounded bg-slate-800 mb-3" />
        <div className="h-8 w-56 rounded bg-slate-800" />
      </div>
    );
  }

  const sc = match.scorecard;
  const activeInn = sc.currentInnings === 2 ? sc.innings2 : sc.innings1;
  const battingTeam = sc.currentInnings === 2 ? match.teamB : match.teamA;
  const minsAgo = offlineMeta ? Math.max(1, Math.round((Date.now() - offlineMeta.savedAt) / 60000)) : 0;

  return (
    <header className="sticky top-0 z-20 rounded-2xl border border-emerald-500/20 bg-[#0d1724]/95 backdrop-blur p-4 shadow-lg">
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 font-medium text-slate-300">
          <span className="uppercase tracking-wider text-emerald-400">{match.title}</span>
          <span className="text-slate-500">· Cycle #{match.currentCycle}</span>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-semibold ${
            connectionState === 'live'
              ? 'bg-emerald-500/15 text-emerald-300'
              : connectionState === 'offline'
              ? 'bg-amber-500/15 text-amber-300'
              : 'bg-sky-500/15 text-sky-300'
          }`}
        >
          {connectionState === 'offline' ? <WifiOff className="h-3.5 w-3.5" /> : <Radio className="h-3.5 w-3.5" />}
          {offlineMeta
            ? `${offlineMeta.isStale ? 'Stale ' : ''}Offline Cache (${minsAgo}m ago)`
            : connectionState.toUpperCase()}
        </span>
      </div>

      <div className="mt-2 flex flex-wrap items-baseline justify-between gap-3" aria-live="polite">
        <div>
          <span className="text-lg font-bold text-slate-200 mr-2">{battingTeam}</span>
          <span className="text-3xl font-extrabold tracking-tight text-white tabular-nums">
            {activeInn.runs}/{activeInn.wickets}
          </span>
          <span className="ml-2 text-sm font-medium text-slate-400 tabular-nums">
            ({activeInn.overs} / {match.oversLimit} ov)
          </span>
        </div>
        <div className="text-right text-xs text-slate-300 tabular-nums">
          <div>CRR <strong className="text-white">{activeInn.runRate.toFixed(2)}</strong></div>
          {sc.targetRuns !== null && (
            <div className="text-amber-300">Target {sc.targetRuns} (Need {Math.max(0, sc.targetRuns - activeInn.runs)})</div>
          )}
        </div>
      </div>

      {activeInn.recentBalls.length > 0 && (
        <div className="mt-3 flex items-center gap-1.5 overflow-x-auto pb-1" aria-label="Recent deliveries">
          {activeInn.recentBalls.map((rb) => (
            <span
              key={rb.seq}
              className={`inline-flex h-7 min-w-7 items-center justify-center rounded-full px-2 text-xs font-bold tabular-nums ${
                rb.isWicket
                  ? 'bg-rose-500 text-white'
                  : rb.isBoundary
                  ? 'bg-emerald-500 text-slate-950'
                  : 'bg-slate-800 text-slate-200'
              }`}
            >
              {rb.label}
            </span>
          ))}
        </div>
      )}
    </header>
  );
}
```

Create `apps/web/src/components/AuthModal.tsx`:
```tsx
import { useState } from 'react';
import { api, ApiError } from '../api/client';
import type { User } from '../types';

export function AuthModal({
  onAuth,
  onClose,
}: {
  onAuth: (token: string, user: User) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res =
        mode === 'login'
          ? await api.login(email, password)
          : await api.signup(email, password, name);
      onAuth(res.token, res.user);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Authentication failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-labelledby="auth-title">
      <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl">
        <div className="flex items-center justify-between mb-4">
          <h2 id="auth-title" className="text-lg font-bold text-white">
            {mode === 'login' ? 'Sign in to Krikbuzz' : 'Create Fan Account'}
          </h2>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-white px-2 py-1" aria-label="Close modal">
            ✕
          </button>
        </div>

        <form onSubmit={submit} className="space-y-3">
          {mode === 'signup' && (
            <input
              type="text"
              required
              placeholder="Display name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          )}
          <input
            type="email"
            required
            placeholder="Email address"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
          <input
            type="password"
            required
            minLength={6}
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
          {error && <p className="text-xs text-rose-400" role="alert">{error}</p>}
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-xl bg-emerald-500 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            {busy ? 'Please wait...' : mode === 'login' ? 'Sign In' : 'Sign Up'}
          </button>
        </form>

        <div className="mt-4 flex items-center justify-between text-xs text-slate-400">
          <button type="button" onClick={() => setMode(mode === 'login' ? 'signup' : 'login')} className="underline hover:text-white">
            {mode === 'login' ? 'Need an account? Sign up' : 'Already have an account? Sign in'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setError('');
              setBusy(true);
              void api
                .demoFanLogin()
                .then((res) => {
                  onAuth(res.token, res.user);
                  onClose();
                })
                .catch((err) => setError(err instanceof ApiError ? err.message : 'Demo login failed'))
                .finally(() => setBusy(false));
            }}
            className="text-emerald-400 hover:underline disabled:opacity-50"
          >
            Demo Fan Login
          </button>
        </div>
      </div>
    </div>
  );
}
```

Create `apps/web/src/components/LiveFeedTab.tsx`:
```tsx
import type { Ball } from '../types';

export function LiveFeedTab({
  balls,
  inningsSummary,
}: {
  balls: Ball[];
  inningsSummary: { innings: number; highlights: string[] } | null;
}) {
  const reversed = [...balls].reverse();

  return (
    <div className="space-y-3">
      {inningsSummary && (
        <section className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
          <h3 className="text-sm font-bold text-amber-300 mb-2">
            Innings {inningsSummary.innings} AI Highlights
          </h3>
          <ul className="list-disc pl-5 space-y-1 text-xs text-slate-200">
            {inningsSummary.highlights.map((h, idx) => (
              <li key={idx}>{h}</li>
            ))}
          </ul>
        </section>
      )}

      {reversed.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-8 text-center text-sm text-slate-400">
          Waiting for the first delivery of this match cycle...
        </div>
      ) : (
        <ul className="space-y-2">
          {reversed.map((b) => (
            <li
              key={b.seq}
              className={`rounded-xl border p-3 transition ${
                b.is_wicket
                  ? 'border-rose-500/40 bg-rose-950/20'
                  : b.runs_bat >= 4
                  ? 'border-emerald-500/30 bg-emerald-950/15'
                  : 'border-slate-800 bg-slate-900/70'
              }`}
            >
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="font-mono font-semibold text-slate-200">
                  Inn {b.innings} · {b.over_num - 1}.{b.ball_in_over} <span className="text-slate-500">(#{b.seq})</span>
                </span>
                <span className="font-bold text-slate-200">
                  {b.is_wicket ? 'WICKET' : `${b.total_runs} run${b.total_runs === 1 ? '' : 's'}`}
                  {b.extra_type !== 'none' ? ` (${b.extra_type})` : ''}
                </span>
              </div>
              <p className="mt-1 text-sm text-slate-100">
                {b.commentary ?? `${b.bowler} to ${b.striker}, ${b.total_runs} run(s).`}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add apps/web/src/components/ScoreboardHeader.tsx apps/web/src/components/AuthModal.tsx apps/web/src/components/LiveFeedTab.tsx
git commit -m "feat(web): add ScoreboardHeader, AuthModal, and LiveFeedTab"
```

---

### Task 17: Scorecard, Predictions & Leaderboard Tabs

**Files:**
- Create: `apps/web/src/components/ScorecardTab.tsx`
- Create: `apps/web/src/components/PredictionsTab.tsx`

- [ ] **Step 1: Implement `ScorecardTab.tsx` and `PredictionsTab.tsx`**

Create `apps/web/src/components/ScorecardTab.tsx`:
```tsx
import type { MatchDTO } from '../types';

export function ScorecardTab({ match }: { match: MatchDTO | null }) {
  if (!match) return <p className="text-sm text-slate-400 p-4">Loading scorecard...</p>;

  const sections = [
    { label: `${match.teamA} — Innings 1`, data: match.scorecard.innings1 },
    { label: `${match.teamB} — Innings 2`, data: match.scorecard.innings2 },
  ];

  return (
    <div className="space-y-4">
      {sections.map((sec) => (
        <section key={sec.label} className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-white">{sec.label}</h3>
            <span className="text-sm font-bold text-emerald-400 tabular-nums">
              {sec.data.runs}/{sec.data.wickets} ({sec.data.overs} ov)
            </span>
          </div>

          {sec.data.batting.length === 0 ? (
            <p className="text-xs text-slate-500">Innings has not started yet.</p>
          ) : (
            <div className="space-y-4">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-1.5">Batter</th>
                      <th className="py-1.5 text-right">R</th>
                      <th className="py-1.5 text-right">B</th>
                      <th className="py-1.5 text-right">4s</th>
                      <th className="py-1.5 text-right">6s</th>
                      <th className="py-1.5 text-right">SR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 tabular-nums">
                    {sec.data.batting.map((b) => (
                      <tr key={b.name}>
                        <td className="py-1.5">
                          <span className="font-medium text-slate-200">{b.name}</span>
                          <span className="block text-[11px] text-slate-500">{b.out ? b.dismissal : 'not out'}</span>
                        </td>
                        <td className="py-1.5 text-right font-bold text-white">{b.runs}</td>
                        <td className="py-1.5 text-right text-slate-300">{b.balls}</td>
                        <td className="py-1.5 text-right text-slate-400">{b.fours}</td>
                        <td className="py-1.5 text-right text-slate-400">{b.sixes}</td>
                        <td className="py-1.5 text-right text-slate-400">{b.strikeRate.toFixed(1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-1.5">Bowler</th>
                      <th className="py-1.5 text-right">O</th>
                      <th className="py-1.5 text-right">R</th>
                      <th className="py-1.5 text-right">W</th>
                      <th className="py-1.5 text-right">Econ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 tabular-nums">
                    {sec.data.bowling.map((bw) => (
                      <tr key={bw.name}>
                        <td className="py-1.5 text-slate-200">{bw.name}</td>
                        <td className="py-1.5 text-right text-slate-300">{bw.overs}</td>
                        <td className="py-1.5 text-right text-slate-300">{bw.runs}</td>
                        <td className="py-1.5 text-right font-bold text-emerald-400">{bw.wickets}</td>
                        <td className="py-1.5 text-right text-slate-400">{bw.economy.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
```

Create `apps/web/src/components/PredictionsTab.tsx`:
```tsx
import { useState } from 'react';
import { api, ApiError } from '../api/client';
import type { LeaderboardEntry, MatchDTO, User } from '../types';

const BUCKETS: Array<'0-5' | '6-10' | '11+'> = ['0-5', '6-10', '11+'];

export function PredictionsTab({
  match,
  leaderboard,
  token,
  user,
  onRequireAuth,
}: {
  match: MatchDTO | null;
  leaderboard: LeaderboardEntry[];
  token: string | null;
  user: User | null;
  onRequireAuth: () => void;
}) {
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const nextOver = match?.scorecard.nextPredictableOver ?? 1;
  const oversLimit = match?.oversLimit ?? 5;
  const canPredict = nextOver <= oversLimit;

  const submit = async (bucket: '0-5' | '6-10' | '11+') => {
    if (!user) {
      onRequireAuth();
      return;
    }
    if (!match) return;
    setBusy(true);
    setStatusMsg('');
    setErrorMsg('');
    try {
      await api.placePrediction(match.id, match.currentInnings, nextOver, bucket, token);
      setStatusMsg(`Locked in "${bucket}" for Innings ${match.currentInnings}, Over ${nextOver}!`);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Prediction failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
        <h3 className="text-sm font-bold text-white">Predict Next Over Runs</h3>
        <p className="mt-1 text-xs text-slate-400">
          10 pts exact · 3 pts adjacent bucket. Locks as soon as Over {nextOver} starts.
        </p>

        {canPredict ? (
          <div className="mt-3 grid grid-cols-3 gap-2">
            {BUCKETS.map((b) => (
              <button
                key={b}
                type="button"
                disabled={busy}
                onClick={() => void submit(b)}
                className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 py-3 text-sm font-bold text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
              >
                {b} runs
              </button>
            ))}
          </div>
        ) : (
          <p className="mt-3 text-xs text-amber-300">All overs in this innings have started.</p>
        )}

        {statusMsg && <p className="mt-2 text-xs text-emerald-400">{statusMsg}</p>}
        {errorMsg && <p className="mt-2 text-xs text-rose-400" role="alert">{errorMsg}</p>}
      </section>

      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
        <h3 className="text-sm font-bold text-white mb-2">Live Leaderboard</h3>
        {leaderboard.length === 0 ? (
          <p className="text-xs text-slate-500">No scored predictions yet for this cycle.</p>
        ) : (
          <ol className="divide-y divide-slate-800 text-sm">
            {leaderboard.map((row, idx) => (
              <li key={row.userId} className="flex items-center justify-between py-2">
                <span className="text-slate-200">
                  <span className="mr-2 text-slate-500">#{idx + 1}</span>
                  {row.name}
                </span>
                <span className="font-bold text-emerald-400 tabular-nums">
                  {row.points} pts <span className="text-xs text-slate-500">({row.exactHits} exact)</span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add apps/web/src/components/ScorecardTab.tsx apps/web/src/components/PredictionsTab.tsx
git commit -m "feat(web): add ScorecardTab and PredictionsTab with live leaderboard"
```

---

### Task 18: Moderated Chat Tab & Voice-Enabled "Ask the Match" Tab (Bonus B3)

**Files:**
- Create: `apps/web/src/components/ChatTab.tsx`
- Create: `apps/web/src/components/AskTab.tsx`

- [ ] **Step 1: Implement `ChatTab.tsx` and `AskTab.tsx`**

Create `apps/web/src/components/ChatTab.tsx`:
```tsx
import { useState } from 'react';
import { Send } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { ChatMessage, User } from '../types';

export function ChatTab({
  matchId,
  messages,
  token,
  user,
  onRequireAuth,
}: {
  matchId: string;
  messages: ChatMessage[];
  token: string | null;
  user: User | null;
  onRequireAuth: () => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequireAuth();
      return;
    }
    if (!text.trim()) return;
    setBusy(true);
    setError('');
    try {
      await api.postChat(matchId, text.trim(), token);
      setText('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to send message');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col rounded-2xl border border-slate-800 bg-slate-900/70 p-4 h-[420px]">
      <div className="flex-1 overflow-y-auto space-y-2 pr-1">
        {messages.length === 0 ? (
          <p className="text-xs text-slate-500 text-center pt-10">No chat messages yet. Start the cheer!</p>
        ) : (
          messages.map((m) => (
            <div key={m.id} className="rounded-xl bg-slate-950/80 px-3 py-2 text-xs">
              <span className="font-bold text-emerald-400 mr-2">{m.userName}:</span>
              <span className="text-slate-200">{m.text}</span>
            </div>
          ))
        )}
      </div>

      {error && <p className="mt-2 text-xs text-rose-400" role="alert">{error}</p>}

      <form onSubmit={submit} className="mt-3 flex gap-2">
        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={user ? 'Send a cheer (max 5 / 10s)...' : 'Sign in to chat...'}
          aria-label="Chat message"
          className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
        />
        <button
          type="submit"
          disabled={busy}
          aria-label="Send chat message"
          className="rounded-xl bg-emerald-500 px-3.5 py-2 text-slate-950 font-bold hover:bg-emerald-400 disabled:opacity-50"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
}
```

Create `apps/web/src/components/AskTab.tsx`:
```tsx
import { useState } from 'react';
import { Mic, MicOff, Sparkles } from 'lucide-react';
import { api, ApiError } from '../api/client';

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

export function AskTab({ matchId }: { matchId: string }) {
  const [question, setQuestion] = useState('');
  const [qaList, setQaList] = useState<Array<{ q: string; a: string }>>([]);
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const ask = async (qText: string) => {
    const trimmed = qText.trim();
    if (!trimmed) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.askMatch(matchId, trimmed);
      setQaList((prev) => [{ q: trimmed, a: res.answer }, ...prev]);
      setQuestion('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not ask match');
    } finally {
      setBusy(false);
    }
  };

  const toggleVoice = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRec = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SpeechRec) {
      setError('Voice input is not supported in this browser.');
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    setListening(true);
    rec.onresult = (e) => {
      const transcript = e.results[0]?.[0]?.transcript ?? '';
      setQuestion(transcript);
      void ask(transcript);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  };

  return (
    <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="flex items-center gap-2 text-sm font-bold text-white">
        <Sparkles className="h-4 w-4 text-emerald-400" />
        Ask the Match (Strictly Grounded AI)
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask(question);
        }}
        className="flex gap-2"
      >
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="e.g. Who is the top scorer?"
          aria-label="Ask a question about this match"
          className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
        />
        <button
          type="button"
          onClick={toggleVoice}
          aria-label={listening ? 'Listening' : 'Voice question'}
          className={`rounded-xl border px-3 py-2 ${
            listening ? 'border-rose-500 bg-rose-500/20 text-rose-300' : 'border-slate-700 bg-slate-950 text-slate-300'
          }`}
        >
          {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
        </button>
        <button
          type="submit"
          disabled={busy}
          className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
        >
          {busy ? '...' : 'Ask'}
        </button>
      </form>

      {error && <p className="text-xs text-rose-400" role="alert">{error}</p>}

      <div className="space-y-2 max-h-72 overflow-y-auto">
        {qaList.map((item, idx) => (
          <div key={idx} className="rounded-xl bg-slate-950/80 p-3 text-xs space-y-1">
            <div className="font-semibold text-emerald-300">Q: {item.q}</div>
            <div className="text-slate-200">A: {item.a}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add apps/web/src/components/ChatTab.tsx apps/web/src/components/AskTab.tsx
git commit -m "feat(web): add ChatTab and Voice-enabled AskTab (Bonus B3)"
```

---

### Task 19: App Shell, Accessible Tabs, PWA Offline & Wicket Push Service Worker (Bonus B1 & B2)

**Files:**
- Create: `apps/web/src/sw.ts`
- Create: `apps/web/src/App.tsx`
- Create: `apps/web/src/main.tsx`
- Create: `apps/web/public/pwa-192.png`, `apps/web/public/pwa-512.png`
- Modify: `apps/web/vite.config.ts`

- [ ] **Step 1: Generate valid `192x192` and `512x512` PNG PWA icons and create `sw.ts`, `App.tsx`, `main.tsx`, and `vite.config.ts`**

Run once to generate valid solid emerald-dark PNG icons (no external image tool required):
```bash
node -e "
const fs = require('fs'), zlib = require('zlib');
fs.mkdirSync('apps/web/public', { recursive: true });
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) { c ^= b; for (let i=0;i<8;i++) c = (c>>>1) ^ (c&1 ? 0xedb88320 : 0); }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length, 0); b.write(type, 4, 4, 'ascii'); data.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
  return b;
}
function makePng(size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) {
    const border = x < size * 0.1 || x > size * 0.9;
    row[1 + x*3] = border ? 16 : 9; row[2 + x*3] = border ? 185 : 17; row[3 + x*3] = border ? 129 : 26;
  }
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}
fs.writeFileSync('apps/web/public/pwa-192.png', makePng(192));
fs.writeFileSync('apps/web/public/pwa-512.png', makePng(512));
"
```

Create `apps/web/src/sw.ts`:
```ts
/// <reference lib="webworker" />
import { precacheAndRoute } from 'workbox-precaching';

declare const self: ServiceWorkerGlobalScope;

precacheAndRoute(self.__WB_MANIFEST);

self.addEventListener('push', (event) => {
  const data = event.data?.json() as { title?: string; body?: string; url?: string } | undefined;
  event.waitUntil(
    self.registration.showNotification(data?.title ?? 'Krikbuzz Live Wicket!', {
      body: data?.body ?? 'A wicket just fell in the live match.',
      data: { url: data?.url ?? '/' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(event.notification.data?.url ?? '/'));
});
```

Update `apps/web/vite.config.ts`:
```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'autoUpdate',
      manifest: {
        name: 'Krikbuzz Live',
        short_name: 'Krikbuzz',
        description: 'Real-time cricket match centre with AI',
        theme_color: '#09111a',
        background_color: '#09111a',
        display: 'standalone',
        icons: [
          { src: '/pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
    }),
  ],
  server: {
    proxy: {
      '/api': 'http://localhost:4000',
      '/ws': { target: 'ws://localhost:4000', ws: true },
    },
  },
});
```

Create `apps/web/src/App.tsx`:
```tsx
import { useEffect, useState } from 'react';
import { Bell, LogIn, LogOut } from 'lucide-react';
import { api } from './api/client';
import { AskTab } from './components/AskTab';
import { AuthModal } from './components/AuthModal';
import { ChatTab } from './components/ChatTab';
import { LiveFeedTab } from './components/LiveFeedTab';
import { PredictionsTab } from './components/PredictionsTab';
import { ScoreboardHeader } from './components/ScoreboardHeader';
import { ScorecardTab } from './components/ScorecardTab';
import { useMatchSocket } from './hooks/useMatchSocket';
import type { User } from './types';

type TabId = 'feed' | 'scorecard' | 'predict' | 'chat' | 'ask';
const TABS: Array<{ id: TabId; label: string }> = [
  { id: 'feed', label: 'Live' },
  { id: 'scorecard', label: 'Scorecard' },
  { id: 'predict', label: 'Predict' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask AI' },
];

export function App() {
  const matchId = 'demo';
  const { match, balls, leaderboard, chat, inningsSummary, connectionState, offlineMeta } = useMatchSocket(matchId);
  const [activeTab, setActiveTab] = useState<TabId>('feed');
  const [showAuth, setShowAuth] = useState(false);
  const [pushState, setPushState] = useState<string>('');
  // JWT lives in HttpOnly cookie (XSS-safe); sessionStorage holds non-sensitive UI profile only
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(() => {
    const raw = sessionStorage.getItem('krikbuzz:user');
    return raw ? JSON.parse(raw) : null;
  });

  useEffect(() => {
    void api
      .me()
      .then((res) => {
        setUser(res.user);
        sessionStorage.setItem('krikbuzz:user', JSON.stringify(res.user));
      })
      .catch(() => {});
  }, []);

  const handleAuth = (newToken: string, newUser: User) => {
    sessionStorage.setItem('krikbuzz:user', JSON.stringify(newUser));
    setToken(newToken);
    setUser(newUser);
  };

  const logout = () => {
    sessionStorage.removeItem('krikbuzz:user');
    setToken(null);
    setUser(null);
    void api.logout().catch(() => {});
  };

  const enableWicketAlerts = async () => {
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        setPushState('Push unsupported');
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        setPushState('Denied');
        return;
      }
      const { publicKey } = await api.getVapidKey();
      if (!publicKey) {
        setPushState('VAPID not configured');
        return;
      }
      const padding = '='.repeat((4 - (publicKey.length % 4)) % 4);
      const base64 = (publicKey + padding).replace(/-/g, '+').replace(/_/g, '/');
      const rawData = window.atob(base64);
      const applicationServerKey = new Uint8Array([...rawData].map((c) => c.charCodeAt(0)));
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      await api.subscribePush(sub.toJSON(), token);
      setPushState('Alerts On');
    } catch {
      setPushState('Failed');
    }
  };

  const onTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key === 'ArrowRight') setActiveTab(TABS[(idx + 1) % TABS.length].id);
    if (e.key === 'ArrowLeft') setActiveTab(TABS[(idx - 1 + TABS.length) % TABS.length].id);
  };

  return (
    <div className="mx-auto min-h-screen max-w-4xl px-3 pb-24 pt-3 sm:px-6">
      <nav className="mb-3 flex items-center justify-between">
        <span className="text-base font-black tracking-tight text-white">
          KRIKBUZZ <span className="text-emerald-400">LIVE</span>
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void enableWicketAlerts()}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:border-emerald-500/40"
          >
            <Bell className="h-3.5 w-3.5 text-emerald-400" />
            {pushState || 'Wicket Alerts'}
          </button>
          {user ? (
            <button
              type="button"
              onClick={logout}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200"
            >
              <span>{user.name}</span>
              <LogOut className="h-3.5 w-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setShowAuth(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950"
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign In
            </button>
          )}
        </div>
      </nav>

      <ScoreboardHeader match={match} connectionState={connectionState} offlineMeta={offlineMeta} />

      {user?.role === 'admin' && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
          <span className="font-bold text-amber-300 mr-auto">Admin Controls:</span>
          <button
            type="button"
            onClick={() => void api.simulateBall(matchId, token ?? '', {})}
            className="rounded-lg bg-slate-800 px-2.5 py-1 font-semibold text-slate-100 hover:bg-slate-700"
          >
            Simulate Ball
          </button>
          <button
            type="button"
            onClick={() => void api.simulateBall(matchId, token ?? '', { runs: 6 })}
            className="rounded-lg bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-500"
          >
            Simulate 6
          </button>
          <button
            type="button"
            onClick={() => void api.simulateBall(matchId, token ?? '', { isWicket: true, wicketKind: 'bowled' })}
            className="rounded-lg bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-500"
          >
            Simulate Wicket
          </button>
        </div>
      )}

      <div role="tablist" aria-label="Match sections" className="mt-4 grid grid-cols-5 gap-1 rounded-xl bg-slate-900 p-1">
        {TABS.map((t, idx) => (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={activeTab === t.id}
            onClick={() => setActiveTab(t.id)}
            onKeyDown={(e) => onTabKeyDown(e, idx)}
            className={`rounded-lg py-2 text-xs font-bold transition ${
              activeTab === t.id ? 'bg-emerald-500 text-slate-950' : 'text-slate-300 hover:text-white'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <main className="mt-4">
        {activeTab === 'feed' && <LiveFeedTab balls={balls} inningsSummary={inningsSummary} />}
        {activeTab === 'scorecard' && <ScorecardTab match={match} />}
        {activeTab === 'predict' && (
          <PredictionsTab match={match} leaderboard={leaderboard} token={token} user={user} onRequireAuth={() => setShowAuth(true)} />
        )}
        {activeTab === 'chat' && (
          <ChatTab matchId={matchId} messages={chat} token={token} user={user} onRequireAuth={() => setShowAuth(true)} />
        )}
        {activeTab === 'ask' && <AskTab matchId={matchId} />}
      </main>

      {showAuth && <AuthModal onAuth={handleAuth} onClose={() => setShowAuth(false)} />}
    </div>
  );
}
```

Create `apps/web/src/main.tsx`:
```tsx
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
```

- [ ] **Step 2: Build frontend and commit**

Run: `npm --workspace=apps/web run build`
Expected: PASS (`dist/` created with `sw.js` and `manifest.webmanifest`)

```bash
git add apps/web/
git commit -m "feat(web): wire App tabs, offline PWA scorecard (B1), and wicket push UI (B2)"
```

---

### Task 20: Grafana k6 WebSocket SLA & High-Concurrency Stress Tests

**Files:**
- Create: `tests/k6/ws-50-sla.js`
- Create: `tests/k6/stress-scale.js`

- [ ] **Step 1: Create `tests/k6/ws-50-sla.js` (50 concurrent WS clients `<1s` delivery & reconnect replay)**

```js
import ws from 'k6/ws';
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Counter } from 'k6/metrics';

const BASE_HTTP = __ENV.BASE_HTTP || 'http://localhost:4000';
const BASE_WS = __ENV.BASE_WS || 'ws://localhost:4000';

const fanoutTrend = new Trend('ball_fanout_ms');
const seqGaps = new Counter('seq_gaps');
const reconnectMissedRecovered = new Counter('reconnect_recovered');

export const options = {
  vus: 50,
  duration: '25s',
  thresholds: {
    ball_fanout_ms: ['p(95)<1000'],
    seq_gaps: ['count==0'],
  },
};

export default function () {
  const health = http.get(`${BASE_HTTP}/api/health`);
  check(health, { 'health 200': (r) => r.status === 200 });

  let lastSeq = 0;
  const connectedAt = Date.now();

  const res = ws.connect(`${BASE_WS}/ws?matchId=demo&since=0`, {}, function (socket) {
    socket.on('message', (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === 'ball') {
        if (lastSeq > 0 && msg.seq !== lastSeq + 1) {
          seqGaps.add(1);
        }
        lastSeq = msg.seq;

        // Measure live fan-out latency across all 50 VUs (skip pre-connect replayed balls)
        if (msg.created_at) {
          const createdMs = Date.parse(msg.created_at);
          if (createdMs >= connectedAt - 500) {
            const latency = Date.now() - createdMs;
            if (latency >= 0 && latency < 60000) fanoutTrend.add(latency);
          }
        }
      }
    });
    socket.setTimeout(() => socket.close(), 12000);
  });

  check(res, { 'ws connected 101': (r) => r && r.status === 101 });

  // Reconnect replay verification with since=<lastSeq>
  if (lastSeq > 0) {
    sleep(3);
    const reconn = ws.connect(`${BASE_WS}/ws?matchId=demo&since=${lastSeq}`, {}, (socket) => {
      socket.on('message', (raw) => {
        const msg = JSON.parse(raw);
        if (msg.type === 'ball' && msg.seq > lastSeq) {
          reconnectMissedRecovered.add(1);
          lastSeq = msg.seq;
        }
      });
      socket.setTimeout(() => socket.close(), 4000);
    });
    check(reconn, { 'ws reconnect 101': (r) => r && r.status === 101 });
  }
}
```

- [ ] **Step 2: Create `tests/k6/stress-scale.js` (Ramp 100 → 500 → 1000 VUs to benchmark scaling limits)**

```js
import ws from 'k6/ws';
import http from 'k6/http';
import { check } from 'k6';

const BASE_HTTP = __ENV.BASE_HTTP || 'http://localhost:4000';
const BASE_WS = __ENV.BASE_WS || 'ws://localhost:4000';

export const options = {
  stages: [
    { duration: '15s', target: 100 },
    { duration: '20s', target: 500 },
    { duration: '20s', target: 1000 },
    { duration: '10s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.05'],
  },
};

export default function () {
  const m = http.get(`${BASE_HTTP}/api/matches`);
  check(m, { 'matches ok': (r) => r.status === 200 });

  ws.connect(`${BASE_WS}/ws?matchId=demo&since=0`, {}, (socket) => {
    socket.setTimeout(() => socket.close(), 10000);
  });
}
```

- [ ] **Step 3: Commit k6 suite**

```bash
git add tests/k6/
git commit -m "test(k6): add 50-client WS SLA check and 1000-VU ramp stress tests"
```

---

### Task 21: Production Multi-Instance Docker Compose, Dockerfile & Caddyfile

**Files:**
- Create: `apps/server/Dockerfile`
- Create: `infra/Caddy.Dockerfile`
- Create: `infra/Caddyfile`
- Modify: `docker-compose.yml`

- [ ] **Step 1: Create `apps/server/Dockerfile`, `infra/Caddy.Dockerfile`, `infra/Caddyfile`, and update `docker-compose.yml`**

Create `apps/server/Dockerfile`:
```dockerfile
FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --workspace=apps/server
COPY apps/server apps/server
RUN npm --workspace=apps/server run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --omit=dev --workspace=apps/server
COPY --from=builder /app/apps/server/dist apps/server/dist
COPY --from=builder /app/apps/server/src/db/migrations apps/server/dist/db/migrations
CMD ["node", "apps/server/dist/server.js"]
```

Create `infra/Caddy.Dockerfile` (self-contained 2-stage build so `docker compose up --build` needs no prior host build):
```dockerfile
FROM node:22-alpine AS web-builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --workspace=apps/web
COPY apps/web apps/web
RUN npm --workspace=apps/web run build

FROM caddy:2-alpine
COPY infra/Caddyfile /etc/caddy/Caddyfile
COPY --from=web-builder /app/apps/web/dist /srv/web
```

Create `infra/Caddyfile`:
```caddyfile
{$SITE_ADDRESS::80} {
  header {
    X-Content-Type-Options "nosniff"
    X-Frame-Options "DENY"
    Referrer-Policy "strict-origin-when-cross-origin"
    Content-Security-Policy "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; style-src 'self' 'unsafe-inline';"
  }

  handle /api/* {
    reverse_proxy api-1:4000 api-2:4000 {
      lb_policy round_robin
    }
  }

  handle /ws* {
    reverse_proxy api-1:4000 api-2:4000 {
      lb_policy round_robin
    }
  }

  handle {
    root * /srv/web
    try_files {path} /index.html
    file_server
  }
}
```

Update `docker-compose.yml`:
```yaml
services:
  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: ${POSTGRES_USER:-krikbuzz}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-krikbuzz}
      POSTGRES_DB: ${POSTGRES_DB:-krikbuzz}
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U krikbuzz -d krikbuzz"]
      interval: 5s
      timeout: 3s
      retries: 10

  redis:
    image: redis:7-alpine
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 10

  api-1:
    build:
      context: .
      dockerfile: apps/server/Dockerfile
    environment:
      NODE_ENV: production
      PORT: 4000
      INSTANCE_ID: api-1
      DATABASE_URL: postgres://${POSTGRES_USER:-krikbuzz}:${POSTGRES_PASSWORD:-krikbuzz}@postgres:5432/${POSTGRES_DB:-krikbuzz}
      REDIS_URL: redis://redis:6379
      JWT_SECRET: ${JWT_SECRET:?JWT_SECRET must be set (>=32 chars)}
      SEED_ADMIN_PASSWORD: ${SEED_ADMIN_PASSWORD:?SEED_ADMIN_PASSWORD must be set (>=12 chars)}
      SEED_FAN_PASSWORD: ${SEED_FAN_PASSWORD:?SEED_FAN_PASSWORD must be set (>=12 chars)}
      MODERATION_FAIL_MODE: ${MODERATION_FAIL_MODE:-local-fallback}
      GEMINI_API_KEY: ${GEMINI_API_KEY:-}
      LLM_FALLBACK_URL: ${LLM_FALLBACK_URL:-}
      LLM_FALLBACK_KEY: ${LLM_FALLBACK_KEY:-}
      LLM_FALLBACK_MODEL: ${LLM_FALLBACK_MODEL:-llama-3.1-8b-instant}
      VAPID_PUBLIC_KEY: ${VAPID_PUBLIC_KEY:-}
      VAPID_PRIVATE_KEY: ${VAPID_PRIVATE_KEY:-}
    depends_on:
      postgres: { condition: service_healthy }
      redis: { condition: service_healthy }

  api-2:
    build:
      context: .
      dockerfile: apps/server/Dockerfile
    environment:
      NODE_ENV: production
      PORT: 4000
      INSTANCE_ID: api-2
      DATABASE_URL: postgres://${POSTGRES_USER:-krikbuzz}:${POSTGRES_PASSWORD:-krikbuzz}@postgres:5432/${POSTGRES_DB:-krikbuzz}
      REDIS_URL: redis://redis:6379
      JWT_SECRET: ${JWT_SECRET:?JWT_SECRET must be set (>=32 chars)}
      SEED_ADMIN_PASSWORD: ${SEED_ADMIN_PASSWORD:?SEED_ADMIN_PASSWORD must be set (>=12 chars)}
      SEED_FAN_PASSWORD: ${SEED_FAN_PASSWORD:?SEED_FAN_PASSWORD must be set (>=12 chars)}
      MODERATION_FAIL_MODE: ${MODERATION_FAIL_MODE:-local-fallback}
      GEMINI_API_KEY: ${GEMINI_API_KEY:-}
      LLM_FALLBACK_URL: ${LLM_FALLBACK_URL:-}
      LLM_FALLBACK_KEY: ${LLM_FALLBACK_KEY:-}
      LLM_FALLBACK_MODEL: ${LLM_FALLBACK_MODEL:-llama-3.1-8b-instant}
      VAPID_PUBLIC_KEY: ${VAPID_PUBLIC_KEY:-}
      VAPID_PRIVATE_KEY: ${VAPID_PRIVATE_KEY:-}
    depends_on:
      postgres: { condition: service_healthy }
      redis: { condition: service_healthy }

  simulator:
    build:
      context: .
      dockerfile: apps/server/Dockerfile
    command: ["node", "apps/server/dist/simulator.js"]
    environment:
      NODE_ENV: production
      DATABASE_URL: postgres://${POSTGRES_USER:-krikbuzz}:${POSTGRES_PASSWORD:-krikbuzz}@postgres:5432/${POSTGRES_DB:-krikbuzz}
      REDIS_URL: redis://redis:6379
      JWT_SECRET: ${JWT_SECRET:?JWT_SECRET must be set (>=32 chars)}
      SEED_ADMIN_PASSWORD: ${SEED_ADMIN_PASSWORD:?SEED_ADMIN_PASSWORD must be set (>=12 chars)}
      SEED_FAN_PASSWORD: ${SEED_FAN_PASSWORD:?SEED_FAN_PASSWORD must be set (>=12 chars)}
      GEMINI_API_KEY: ${GEMINI_API_KEY:-}
      LLM_FALLBACK_URL: ${LLM_FALLBACK_URL:-}
      LLM_FALLBACK_KEY: ${LLM_FALLBACK_KEY:-}
      LLM_FALLBACK_MODEL: ${LLM_FALLBACK_MODEL:-llama-3.1-8b-instant}
      SIM_INTERVAL_MS: 2500
      VAPID_PUBLIC_KEY: ${VAPID_PUBLIC_KEY:-}
      VAPID_PRIVATE_KEY: ${VAPID_PRIVATE_KEY:-}
    depends_on:
      postgres: { condition: service_healthy }
      redis: { condition: service_healthy }

  caddy:
    build:
      context: .
      dockerfile: infra/Caddy.Dockerfile
    ports:
      - "80:80"
      - "443:443"
    environment:
      SITE_ADDRESS: ${SITE_ADDRESS:-:80}
    volumes:
      - caddy_data:/data
      - caddy_config:/config
    depends_on:
      - api-1
      - api-2

volumes:
  pgdata:
  caddy_data:
  caddy_config:
```

- [ ] **Step 2: Commit Docker & Caddy setup**

```bash
git add apps/server/Dockerfile infra/Caddy.Dockerfile infra/Caddyfile docker-compose.yml
git commit -m "deploy: add production Dockerfile, Caddyfile, and 2-instance Compose stack"
```

---

### Task 22: README.md, ARCHITECTURE.md & Final Verification

**Files:**
- Create: `README.md`
- Create: `ARCHITECTURE.md`

- [ ] **Step 1: Write `README.md`** (setup, `.env.example` explanation, test logins `admin@krikbuzz.local` / `fan@krikbuzz.local`, feature checklist M1–M7 + G1–G2 + B1–B3, k6 instructions, Oracle VM VCN + `iptables` checklist, AI usage log).
- [ ] **Step 2: Write `ARCHITECTURE.md`** (Mermaid system diagram, PostgreSQL data model, zero-gap WS replay flow, AI grounding guarantees, 100,000-fan bottleneck analysis & mitigation trade-offs).
- [ ] **Step 3: Run full test suite + build + clean-room production Compose smoke test**

Run:
```bash
npm test && npm run build
docker compose down -v && docker compose up -d --build
```
Verify `/api/health`, `POST /api/auth/login` with production `SEED_ADMIN_PASSWORD`, WS `/ws?matchId=demo&since=0` across Caddy (`api-1` + `api-2`), and `k6 run tests/k6/ws-50-sla.js`.
Expected: All unit & contract tests PASS, server & web builds succeed, clean-room production stack healthy with zero migration race errors.

- [ ] **Step 4: Commit docs**

```bash
git add README.md ARCHITECTURE.md
git commit -m "docs: add README.md, ARCHITECTURE.md, AI usage log, and walkthrough guide"
```
