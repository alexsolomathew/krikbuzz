# Software Requirements Specification (SRS) & System Design — Krikbuzz Live

**Date:** 2026-12-21  
**Project:** Krikbuzz Live — Real-Time Cricket Match Centre with AI  
**Target Environment:** Local Docker Compose + Oracle Cloud Always Free VM (Ubuntu + Docker + Caddy)

---

## 1. Purpose & Scope

Krikbuzz Live is a mobile-first real-time cricket match centre designed to broadcast live ball-by-ball updates to concurrent fans in under 1 second, recover missed deliveries seamlessly on reconnect, engage fans with per-over predictions and moderated chat, and provide strictly grounded AI commentary, innings summaries, and Q&A.

### Scope Matrix
- **Mandatory (M1–M7):** Auth & RBAC (`fan`, `admin`), sequenced live feed & cricket scorecard, `<1s` WebSocket fan-out with zero-gap `since=<seq>` replay, per-over predictions & live leaderboard, rate-limited & AI-moderated chat (`422` on abuse), grounded AI ball commentary (non-blocking) & "Ask the match", responsive accessible mobile-first UI.
- **Good to Have (G1–G2):**
  - **G1:** Horizontal WebSocket scaling across 2 API instances (`api-1`, `api-2`) via Redis Pub/Sub behind Caddy.
  - **G2:** AI innings summary with 3 grounded highlights when an innings concludes.
- **Bonus Features:**
  - **B1:** Offline-capable PWA scorecard (Service Worker + persisted latest snapshot).
  - **B2:** Web Push notifications (VAPID) for wickets.
  - **B3:** Voice "Ask the match" via Web Speech API.

---

## 2. System Architecture

### 2.1 High-Level Topology

```
                  ┌──────────────────────────────────────┐
                  │         Caddy Reverse Proxy          │
                  │  TLS · Static PWA · Round-Robin LB   │
                  └───────────┬──────────────┬───────────┘
                              │ /api/* & /ws │
                    ┌─────────▼───┐      ┌───▼─────────┐
                    │   api-1     │      │   api-2     │
                    │ Express+ws  │      │ Express+ws  │
                    └──────┬──────┘      └──────┬──────┘
                           │  ▲              ▲  │
             SQL/Pool      │  │ Redis PubSub │  │ SQL/Pool
          ┌────────────────▼──┼──────────────┼──▼────────────────┐
          │                   │   Redis 7    │                   │
          │  PostgreSQL 16    │  Pub/Sub +   │   simulator       │
          │  (Source of Truth)│  Rate Limit  │   (demo loop 2.5s)│
          └───────────────────┴──────────────┴───────────────────┘
```

### 2.2 Component Responsibilities
1. **`caddy`**: Terminates HTTPS, serves the built React Vite PWA (`apps/web/dist`), and proxies `/api/*` and `/ws` across `api-1` and `api-2`.
2. **`api-1` & `api-2`**: Stateless TypeScript Express + `ws` servers. Enforce auth, RBAC, prediction locking, chat moderation/rate-limiting, grounded AI queries, and WebSocket room subscriptions.
3. **`simulator`**: Dedicated single-process worker sharing the `apps/server` codebase (`simulator.ts`). Drives the always-live `demo` match at a 2.5s cadence so `api-1` and `api-2` never double-emit balls.
4. **`postgres`**: Authoritative persistence for users, matches, sequenced balls, predictions, chat messages, and push subscriptions.
5. **`redis`**:
   - Pub/Sub channels (`match:<id>:events`) for cross-instance fan-out of balls, async AI commentary patches, chat messages, leaderboard updates, and innings summaries.
   - Sliding-window sorted sets (`ratelimit:chat:<matchId>:<userId>`) for distributed 5-msg/10s enforcement.

---

## 3. Data Model (PostgreSQL)

### 3.1 Tables & Constraints

- **`users`**
  - `id` `UUID PRIMARY KEY`
  - `email` `TEXT UNIQUE NOT NULL`
  - `password_hash` `TEXT NOT NULL` (scrypt/bcrypt)
  - `name` `TEXT NOT NULL`
  - `role` `TEXT NOT NULL CHECK (role IN ('fan', 'admin')) DEFAULT 'fan'`
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`

- **`matches`**
  - `id` `TEXT PRIMARY KEY` (includes `'demo'`)
  - `title` `TEXT NOT NULL`
  - `team_a` `TEXT NOT NULL`
  - `team_b` `TEXT NOT NULL`
  - `overs_limit` `INT NOT NULL` (e.g., `5` for brisk demo cycles so over completions, innings switches, and rollovers are frequently observable)
  - `status` `TEXT NOT NULL CHECK (status IN ('live', 'completed'))`
  - `current_cycle` `INT NOT NULL DEFAULT 1`
  - `current_innings` `INT NOT NULL DEFAULT 1`
  - `target_runs` `INT NULL`
  - `next_seq` `INT NOT NULL DEFAULT 0` (atomically incremented inside `BEGIN ... SELECT ... FOR UPDATE` when inserting a ball)
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`

- **`balls`**
  - `id` `BIGSERIAL PRIMARY KEY`
  - `match_id` `TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE`
  - `cycle` `INT NOT NULL`
  - `seq` `INT NOT NULL`
  - `innings` `INT NOT NULL CHECK (innings IN (1, 2))`
  - `over_num` `INT NOT NULL` (1-based over index: over 1 = balls `0.1`..`0.6`)
  - `ball_in_over` `INT NOT NULL` (legal ball count `1..6` within the over; for an illegal ball before ball 1, `0`; after ball 3, stays `3`)
  - `is_legal` `BOOLEAN NOT NULL`
  - `runs_bat` `INT NOT NULL`
  - `extras` `INT NOT NULL`
  - `extra_type` `TEXT NOT NULL CHECK (extra_type IN ('none', 'wide', 'noball', 'bye', 'legbye'))`
  - `total_runs` `INT NOT NULL`
  - `is_wicket` `BOOLEAN NOT NULL DEFAULT false`
  - `wicket_kind` `TEXT NULL`
  - `dismissed_player` `TEXT NULL`
  - `striker` `TEXT NOT NULL`
  - `non_striker` `TEXT NOT NULL`
  - `bowler` `TEXT NOT NULL`
  - `commentary` `TEXT NULL`
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - **Constraint:** `UNIQUE (match_id, seq)`
  - **Index:** `(match_id, cycle, innings, over_num, seq)`

- **`predictions`**
  - `id` `UUID PRIMARY KEY`
  - `match_id` `TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE`
  - `cycle` `INT NOT NULL`
  - `user_id` `UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
  - `innings` `INT NOT NULL CHECK (innings IN (1, 2))`
  - `over_num` `INT NOT NULL`
  - `bucket` `TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+'))`
  - `points_awarded` `INT NULL`
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - **Constraint:** `UNIQUE (match_id, cycle, user_id, innings, over_num)`

- **`chat_messages`**
  - `id` `UUID PRIMARY KEY`
  - `match_id` `TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE`
  - `user_id` `UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
  - `user_name` `TEXT NOT NULL`
  - `text` `TEXT NOT NULL`
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`

- **`push_subscriptions`** (Bonus B2)
  - `id` `UUID PRIMARY KEY`
  - `user_id` `UUID NULL REFERENCES users(id) ON DELETE SET NULL`
  - `endpoint` `TEXT UNIQUE NOT NULL`
  - `p256dh` `TEXT NOT NULL`
  - `auth` `TEXT NOT NULL`
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`

### 3.2 `demo` Cycle Rollover Invariant
When the `demo` match finishes both innings:
- `matches.current_cycle` increments (`cycle → cycle + 1`), `current_innings` resets to `1`, and `target_runs` resets to `NULL`.
- **`matches.next_seq` NEVER resets.** The next ball gets `seq = prev_seq + 1`.
- Scoreboards, prediction windows, and "Ask the match" filter by `cycle = matches.current_cycle`.
- For `GET /api/matches/:id/balls?since=<seq>` and WS `/ws?matchId=<id>&since=<seq>`:
  - When `since > 0`, query returns all balls with `seq > $since ORDER BY seq ASC` (even across a cycle rollover).
  - When `since` is omitted or `0` (fresh client load), query returns all balls of `matches.current_cycle` ordered by `seq ASC`, keeping initial page loads fast even after days of uptime.
- Balls older than `current_cycle - 2` are pruned on cycle rollover so the table stays bounded without breaking recent reconnects.

---

## 4. API & WebSocket Contract

### 4.1 HTTP Endpoints

| Method & Path | Auth | Request Body / Query | Response & Status Codes |
|---|---|---|---|
| `GET /api/health` | Public | — | `200 { "status": "ok" }` |
| `POST /api/auth/signup` | Public | `{ email, password, name }` | `201 { "token": "...", "user": { id, email, name, role: "fan" } }`; `409` duplicate email; `400` invalid input |
| `POST /api/auth/login` | Public | `{ email, password }` | `200 { "token": "...", "user": { id, email, name, role } }`; `401` invalid credentials |
| `GET /api/matches` | Public | — | `200 { "matches": [...] }` (includes live summary scorecard + `currentInnings`, `nextPredictableOver`, `currentCycle`) |
| `GET /api/matches/:id/balls` | Public | `?since=<seq>` (default `0`) | `200 { "balls": [...] }` sorted by `seq ASC`, only `seq > since` |
| `POST /api/matches/:id/predictions` | Bearer (`fan`/`admin`) | `{ innings, over, bucket }` (`'0-5' \| '6-10' \| '11+'`) | `201 { prediction }`; `409` if over already started or duplicate prediction; `400` invalid bucket/over |
| `GET /api/matches/:id/leaderboard` | Public | — | `200 { "leaderboard": [{ userId, name, points, exactHits }] }` ordered by `points DESC` |
| `POST /api/matches/:id/chat` | Bearer (`fan`/`admin`) | `{ text }` | `201 { message }`; `429` rate limit exceeded (>5 msgs / 10s); `422` AI moderation blocked |
| `GET /api/matches/:id/chat` | Public | `?limit=50` | `200 { "messages": [...] }` |
| `POST /api/matches/:id/ask` | Public / Optional Bearer | `{ question }` | `200 { "answer": "...", "grounded": true }` |
| `POST /api/matches/:id/simulate` | Bearer (`admin` ONLY) | Optional `{ runs?, isWicket?, extraType?, wicketKind? }` | `201 { ball, scorecard }`; `401` unauthenticated; `403` non-admin |
| `POST /api/push/subscribe` | Public / Optional Bearer | `{ subscription }` | `201 { "ok": true }` (Bonus B2) |

### 4.2 WebSocket Protocol (`/ws?matchId=<id>&since=<seq>`)

- **Connection:** Subscribes to the match `EventBus` **before** any DB await, then runs a `REPEATABLE READ READ ONLY` Postgres snapshot to validate `matchId` (closing `4004` if unknown) and fetch historical rows, preventing replay race conditions across cycle transitions.
- **Zero-Gap Replay & Client Recovery:**
  1. Register socket listener on the match hub immediately in `replaying = true` state with `liveBuffer = []`.
  2. Query PostgreSQL inside the snapshot transaction (`seq > since` or `current_cycle` when `since = 0`).
  3. Stream each historical row as `{ "type": "ball", "seq": <int>, ... }` (plus precomputed `scorecard` on live events), tracking `lastSentSeq`.
  4. Flush `liveBuffer`: emit any event with `seq > lastSentSeq`, updating `lastSentSeq`.
  5. Transition `replaying = false`; on the client, any detected sequence gap (`ball.seq > lastSeq + 1` due to transient Redis loss) triggers an immediate HTTP catch-up (`GET /api/matches/:id/balls?since=lastSeq`).
- **Heartbeat & Backpressure:** Server pings connected clients every 25s, cleans up listeners on both `close` and `error`, and terminates slow dead sockets (`bufferedAmount > 1MB`).

---

## 5. Domain Logic Rules

### 5.1 Cricket Scoring State Machine (Pure TypeScript Module)
- **Legal vs. Illegal Deliveries:**
  - `'none'`, `'bye'`, `'legbye'` → `is_legal = true` (advances legal ball count `0..6`).
  - `'wide'`, `'noball'` → `is_legal = false` (`total_runs = 1 + runs_bat + extras`, does **not** advance `ball_in_over` or overs).
- **Overs & Run Rate:**
  - `completedOvers = Math.floor(legalBalls / 6)`, `remBalls = legalBalls % 6`.
  - Display overs: `"${completedOvers}.${remBalls}"`.
  - Run rate: `legalBalls > 0 ? Number(((totalRuns * 6) / legalBalls).toFixed(2)) : 0`.
- **Strike Rotation, Wickets & Retired Hurt:**
  - Odd running runs (`runs_bat` or `bye`/`legbye` extras) rotate `striker` and `non_striker`.
  - On wickets (including non-striker run-outs), the exact `dismissed_player` is marked out in the scorecard and replaced by the next batter; `retired hurt` (`is_wicket = false`) replaces the batter without incrementing team/bowler wickets.
  - On the 6th legal ball of an over, ends rotate after any dismissal/runs, bowler rotates, and over scoring triggers atomically.
- **Innings End:** Occurs when `wickets === 10` OR `legalBalls === overs_limit * 6` OR (in innings 2) `totalRuns >= target_runs`.

### 5.2 Predictions Locking & Scoring
- **Locking:** Over `(innings, over)` is locked as soon as `innings < match.current_innings` OR at least 1 ball (legal or illegal) exists for `(match_id, current_cycle, innings, over)`.
- **Scoring:** When over `(innings, over)` finishes (6th legal ball or innings closes):
  - Compute `overRuns = SUM(total_runs)` for that `(cycle, innings, over)`.
  - Actual bucket: `0-5` if `<= 5`, `6-10` if `6..10`, `11+` if `>= 11`.
  - Bucket indices: `{'0-5': 0, '6-10': 1, '11+': 2}`.
  - Points: `diff === 0 ? 10 : diff === 1 ? 3 : 0`.

### 5.3 Chat Rate Limit & Moderation
- **Rate Limit:** Redis `ZSET` per `(matchId, userId)` with 10,000 ms sliding window. Atomic check; >5 requests in 10s returns `429`.
- **Moderation:** Fast deterministic blocklist + spam/flood check followed by Gemini moderation (3s timeout). `MODERATION_FAIL_MODE` explicitly governs LLM outage behaviour (`local-fallback` keeps deterministic checks active; `strict` returns `503`). Toxic/abusive content returns HTTP `422 Unprocessable Entity`.

### 5.4 AI Grounding & Non-Blocking Commentary
- **Commentary (M6a):** Ball inserts with `commentary: null` and broadcasts immediately. Async worker uses LLM on high-signal balls (wickets, 4s, 6s, over-end) and deterministic cricket templates on routine balls so free-tier quota is never exhausted.
- **Ask the Match (M6b):** TypeScript aggregator computes verified `MatchSnapshot`. Post-generation numeric grounding validator rejects any LLM reply containing numbers absent from `MatchSnapshot` and falls back to the deterministic stats engine.
- **Innings Summary (G2):** On innings completion, Gemini produces 3 grounded highlight bullets from that innings' verified `MatchSnapshot`, broadcast via `{ type: "innings_summary", innings, highlights }`.

---

## 6. Testing & Verification Strategy

1. **Unit Tests (Vitest):**
   - Cricket scoring math (wides, no-balls, strike rotation, over rollover, run rate, cycle rollover).
   - Prediction locking & bucket scoring (`0-5`, `6-10`, `11+`, adjacency `10`/`3`/`0`).
   - AI grounding context builder & refusal guards.
   - WS zero-gap replay buffer-and-flush logic.
2. **Integration & Contract Tests (Vitest + Supertest + `ws`):**
   - Every required endpoint (`health`, `auth/signup`, `auth/login`, `matches`, `balls?since`, `predictions`, `leaderboard`, `chat` rate limit & `422` moderation, `ask`, `simulate` `401`/`403`/`201`).
   - WS reconnect replay with `since=<seq>` under concurrent simulated balls.
3. **Load & Stress Tests (Grafana k6):**
   - `tests/k6/ws-50-sla.js`: 50 concurrent WebSocket fans verifying `< 1000 ms` end-to-end ball delivery & zero sequence gaps.
   - `tests/k6/stress-scale.js`: Ramping HTTP + WS test (100 → 500 → 1,000+ VUs) to empirically measure p95 latency and identify bottlenecks for the 100,000-fan scaling analysis.

---

## 7. Security & Operational Requirements

- Passwords hashed with Node `crypto.scrypt` + per-user salt; JWT signed with explicit `JWT_SECRET` (production rejects missing/dev-default secrets and requires explicit `SEED_ADMIN_PASSWORD` / `SEED_FAN_PASSWORD`).
- Browser sessions store JWTs in `HttpOnly; SameSite=Lax` cookies (XSS-safe) while API routes continue accepting `Authorization: Bearer <token>`; `helmet` enforces CSP and security headers.
- Express 4 async routes wrapped in `asyncHandler` with centralized error handling.
- No secrets committed to Git; `.env.example` documents all required variables (`DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `GEMINI_API_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`).
- Seeded demo accounts (1 admin, 1 fan) created idempotently on startup and documented in `README.md` for evaluators.
- Accessibility: semantic landmarks, keyboard-navigable tabs (`ArrowLeft`/`ArrowRight`), `aria-live="polite"` scoreboard region, high-contrast color tokens.
