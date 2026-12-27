# Krikbuzz Live — Real-Time Cricket Match Centre with AI

[![CI](https://github.com/alexsolomathew/krikbuzz/actions/workflows/ci.yml/badge.svg)](https://github.com/alexsolomathew/krikbuzz/actions/workflows/ci.yml)

A mobile-first, horizontally scalable real-time cricket match centre built with **TypeScript, Express, WebSockets (`ws`), PostgreSQL 16, Redis 7, React 19, Tailwind CSS v4, and Caddy 2**. It broadcasts live ball-by-ball updates in under 1 second, recovers missed deliveries without gaps on reconnect, powers atomic per-over predictions and rate-limited AI-moderated chat, and provides strictly grounded AI commentary, innings summaries, and match Q&A.

> **Live Deployment (Oracle Cloud Always Free ARM64 + Caddy HTTPS):** https://krickbizz.duckdns.org/
> - **Match Format:** **T20 (`20` overs/innings)** — `India vs Australia · T20 Live` with continuous simulator loop.
> - **Viewer-Aware AI & Fallback Chain:** Simulator skips AI commentary/summary when zero WebSocket viewers are connected (`match:<id>:active_viewer` Redis TTL `90s`). Chain: Gemini (`gemini-3.5-flash-lite` → `gemini-3.1-flash-lite` on `429` with `60s` cooldown skip) → OpenAI-compatible fallback (`LLM_FALLBACK_*`, e.g., **free.ai `qwen7b`** / **Groq `qwen/qwen3.8-27b`**) → deterministic templates/engine (`commentary_source`: `ai` vs `template` persisted per ball).
> - **Current-Cycle-Only Grounded Ask:** Compact T20 match snapshot sent to LLM (reads only the current live cycle; no `previousCycle` fallback) with typo normalization, fuzzy surname matching, and strict numeric grounding validation.
> - **50-VU `k6` (live VM with AI active, `ws-50-sla.js`):** `300/300` checks (`100%`), `ball_fanout_ms p(95)=19ms`, `seq_gaps=0`, `reconnect_recovered=200`, `http_req_duration p(95)=66.19ms`, `0.00%` failed.
> - **Unit/Integration Tests:** `14` test files, `69` tests (`vitest`).

---

## Table of Contents

1. [Feature Matrix (`M1–M7`, `G1–G2`, `B1–B3`)](#1-feature-matrix-m1m7-g1g2-b1b3)
2. [Architecture Summary & Tech Stack](#2-architecture-summary--tech-stack)
3. [Quick Start — Two Modes](#3-quick-start--two-modes)
4. [Environment Variables Reference](#4-environment-variables-reference)
5. [Evaluator & Human Walkthrough Guide](#5-evaluator--human-walkthrough-guide)
6. [API & WebSocket Contract Summary](#6-api--websocket-contract-summary)
7. [Testing & Load Verification (Vitest + Grafana k6)](#7-testing--load-verification-vitest--grafana-k6)
8. [Oracle Cloud Always Free VM Deployment Checklist](#8-oracle-cloud-always-free-vm-deployment-checklist)
9. [AI Usage & Verification Log](#9-ai-usage--verification-log)

---

## 1. Feature Matrix (`M1–M7`, `G1–G2`, `B1–B3`)

| ID | Feature | Status | Summary | Primary Implementation |
|---|---|---|---|---|
| **M1** | Auth & RBAC (`fan`, `admin`) | **Done** | Email/password signup & login (`crypto.scrypt` + per-user salt), one-click Demo Fan login, JWT stored in `HttpOnly; SameSite=Lax` cookie (`kb_token`) with Bearer fallback, admin role gating. | [`apps/server/src/routes/auth.ts`](apps/server/src/routes/auth.ts), [`apps/server/src/services/authService.ts`](apps/server/src/services/authService.ts), [`apps/server/src/middleware/auth.ts`](apps/server/src/middleware/auth.ts), [`apps/web/src/components/AuthModal.tsx`](apps/web/src/components/AuthModal.tsx) |
| **M2** | Sequenced Live Feed & Cricket Scorecard | **Done** | Pure TS cricket state machine handling wides, no-balls, byes, leg-byes, strike rotation, non-striker run-outs, retired hurt, over/innings/cycle rollover, and full batting/bowling tables. | [`apps/server/src/domain/cricketEngine.ts`](apps/server/src/domain/cricketEngine.ts), [`apps/server/src/services/ballService.ts`](apps/server/src/services/ballService.ts), [`apps/web/src/components/ScorecardTab.tsx`](apps/web/src/components/ScorecardTab.tsx), [`apps/web/src/components/LiveFeedTab.tsx`](apps/web/src/components/LiveFeedTab.tsx) |
| **M3** | `<1s` WebSocket Fan-Out & Zero-Gap Replay | **Done** | `/ws?matchId=<id>&since=<seq>` subscribes to Redis event bus before a `REPEATABLE READ READ ONLY` DB snapshot, flushes buffered live events without duplicates, and recovers any client sequence gap via HTTP. | [`apps/server/src/realtime/wsHub.ts`](apps/server/src/realtime/wsHub.ts), [`apps/server/src/routes/matches.ts`](apps/server/src/routes/matches.ts), [`apps/web/src/hooks/useMatchSocket.ts`](apps/web/src/hooks/useMatchSocket.ts) |
| **M4** | Per-Over Predictions & Live Leaderboard | **Done** | Predict next over runs (`0-5`, `6-10`, `11+`). Atomic `FOR SHARE` over-start lock (`409` after ball 1), `10`/`3`/`0` scoring on over/innings end, and live `leaderboard_update` WS push. | [`apps/server/src/services/predictionService.ts`](apps/server/src/services/predictionService.ts), [`apps/server/src/routes/predictions.ts`](apps/server/src/routes/predictions.ts), [`apps/web/src/components/PredictionsTab.tsx`](apps/web/src/components/PredictionsTab.tsx) |
| **M5** | Rate-Limited & AI-Moderated Chat | **Done** | Stage-1 local blocklist/flood check (`422`), Redis Lua `ZSET` sliding-window limiter (`5` msgs / `10s` → `429`), Stage-2 LLM moderation (`422` blocked / `503` in `strict` mode on AI outage). | [`apps/server/src/routes/chat.ts`](apps/server/src/routes/chat.ts), [`apps/server/src/services/moderationService.ts`](apps/server/src/services/moderationService.ts), [`apps/server/src/services/rateLimitService.ts`](apps/server/src/services/rateLimitService.ts), [`apps/web/src/components/ChatTab.tsx`](apps/web/src/components/ChatTab.tsx) |
| **M6** | Non-Blocking AI Commentary & Ask the Match | **Done** | Balls broadcast immediately with `commentary: null`, patched asynchronously via `ball_commentary` (LLM on every ball by default via `AI_COMMENTARY_MODE=all`; optional `high-signal` mode, deterministic templates on fallback). Q&A is rate-limited (`120/min`), reads only the current live match cycle (no `previousCycle` fallback), and enforces compact T20 `MatchSnapshot` + numeric grounding validation. | [`apps/server/src/services/commentaryService.ts`](apps/server/src/services/commentaryService.ts), [`apps/server/src/services/askService.ts`](apps/server/src/services/askService.ts), [`apps/server/src/services/aiClient.ts`](apps/server/src/services/aiClient.ts), [`apps/web/src/components/AskTab.tsx`](apps/web/src/components/AskTab.tsx) |
| **M7** | Accessible Mobile-First UI & Admin Simulation | **Done** | Semantic landmarks, keyboard-navigable `role="tablist"` (`ArrowLeft`/`ArrowRight`), `aria-live="polite"` scoreboard, and admin ball simulation endpoint & UI toolbar. | [`apps/web/src/App.tsx`](apps/web/src/App.tsx), [`apps/web/src/components/ScoreboardHeader.tsx`](apps/web/src/components/ScoreboardHeader.tsx), [`apps/server/src/routes/matches.ts`](apps/server/src/routes/matches.ts) |
| **G1** | Horizontal WS Scaling (`api-1` + `api-2`) | **Done** | Caddy 2 round-robin load balancing across two stateless API containers synced via Redis `PSUBSCRIBE match:*:events`, with a dedicated `simulator` worker and Postgres advisory lock (`88421`) for safe concurrent startup. | [`docker-compose.yml`](docker-compose.yml), [`infra/Caddyfile`](infra/Caddyfile), [`apps/server/src/realtime/redisEventBus.ts`](apps/server/src/realtime/redisEventBus.ts), [`apps/server/src/simulator.ts`](apps/server/src/simulator.ts), [`apps/server/src/db/migrate.ts`](apps/server/src/db/migrate.ts) |
| **G2** | AI Innings Summary | **Done** | Emits 3 grounded highlight bullets via `{ type: "innings_summary", innings, highlights }` at the end of each innings (with deterministic fallback). | [`apps/server/src/services/commentaryService.ts`](apps/server/src/services/commentaryService.ts), [`apps/web/src/components/LiveFeedTab.tsx`](apps/web/src/components/LiveFeedTab.tsx) |
| **B1** | Offline-Capable PWA Scorecard | **Done** | Workbox `injectManifest` Service Worker precaching + `localStorage` snapshot cache (`krikbuzz:offline:match_snapshot:v1`) with offline age & 15-minute staleness badge. | [`apps/web/vite.config.ts`](apps/web/vite.config.ts), [`apps/web/src/sw.ts`](apps/web/src/sw.ts), [`apps/web/src/api/client.ts`](apps/web/src/api/client.ts) |
| **B2** | Wicket Web Push Notifications (VAPID) | **Done** | Browser push subscription storage (`push_subscriptions`), VAPID wicket alerts from server/simulator, and automatic `404`/`410` dead-subscription cleanup. | [`apps/server/src/routes/push.ts`](apps/server/src/routes/push.ts), [`apps/server/src/services/pushService.ts`](apps/server/src/services/pushService.ts), [`apps/web/src/sw.ts`](apps/web/src/sw.ts) |
| **B3** | Voice "Ask the Match" | **Done** | Browser Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`, `en-IN`) microphone toggle in the Ask AI tab with live interim transcription (`interimResults: true`). | [`apps/web/src/components/AskTab.tsx`](apps/web/src/components/AskTab.tsx) |

---

## 2. Architecture Summary & Tech Stack

- **Reverse Proxy & Static PWA:** Caddy 2 (`caddy:2-alpine`) terminates TLS (automatic Let's Encrypt when `SITE_ADDRESS` is a domain), serves the built React Vite PWA from `/srv/web`, and round-robin proxies `/api/*` and `/ws*` to `api-1:4000` and `api-2:4000`.
- **Stateless API Tier (`api-1`, `api-2`):** Node.js 22, TypeScript, Express 4 (`helmet`, `cors`, `asyncHandler`), `ws` 8, `zod`, `jsonwebtoken`, `web-push`.
- **Simulator Worker (`simulator`):** Dedicated single-process container running `apps/server/dist/simulator.js` to tick the always-live `demo` match every `SIM_INTERVAL_MS` (`2500` ms default) without duplicate emissions across API replicas.
- **Database:** PostgreSQL 16 (`postgres:16-alpine`) with `pg` pool (`max: 20` per process), transactional `SELECT ... FOR UPDATE` sequencing, and serialized advisory-locked migrations.
- **Pub/Sub & Rate Limiting:** Redis 7 (`redis:7-alpine`) via `ioredis` (`match:<id>:events` pattern subscription + atomic Lua `ZSET` sliding-window rate limiter).
- **Frontend:** React 19, Vite 6, Tailwind CSS v4 (`@tailwindcss/vite`), `vite-plugin-pwa` (Workbox `injectManifest`), Lucide React icons.
- **Testing & Load:** Vitest 2 + Supertest + `ws` (unit & integration contract suites), Grafana k6 (`ws-50-sla.js`, `stress-scale.js`).

> See [ARCHITECTURE.md](ARCHITECTURE.md) for Mermaid diagrams, full schema details, zero-gap replay mechanics, AI grounding guards, and 100,000-fan scaling analysis.

---

## 3. Quick Start — Two Modes

### Prerequisites
- Node.js `>= 22` and npm
- Docker & Docker Compose v2

### Mode A: Local Development (`docker-compose.dev.yml` + Vite Dev Server)

1. **Install dependencies and configure `.env`:**
   ```bash
   cp .env.example .env
   npm ci
   ```

2. **Start PostgreSQL 16 and Redis 7:**
   ```bash
   docker compose -f docker-compose.dev.yml up -d
   ```
   > **Port conflict tip:** If host ports `5432` or `6379` are already occupied (e.g., by a local Postgres/Redis install), override the host bindings and update `DATABASE_URL` / `REDIS_URL` in `.env`:
   > ```bash
   > POSTGRES_HOST_PORT=5433 REDIS_HOST_PORT=6380 docker compose -f docker-compose.dev.yml up -d
   > ```
   > Then set `DATABASE_URL=postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz` and `REDIS_URL=redis://localhost:6380` in `.env`.

3. **Run the test suite:**
   ```bash
   npm test
   ```

4. **Start the API server, simulator worker, and Vite dev server (3 terminals):**
   ```bash
   npm run dev:server   # Express + WS on http://localhost:4000
   npm run dev:sim      # Always-live demo loop (2.5s cadence)
   npm run dev:web      # Vite PWA dev server on http://localhost:5173 (proxies /api and /ws)
   ```

---

### Mode B: Production Multi-Instance Stack (`docker-compose.yml` + Caddy)

`docker-compose.yml` boots `postgres`, `redis`, `api-1`, `api-2`, `simulator`, and `caddy` (`HTTP_PORT` 80 / `HTTPS_PORT` 443).

In `NODE_ENV=production`, [`apps/server/src/config.ts`](apps/server/src/config.ts) and [`apps/server/src/db/migrate.ts`](apps/server/src/db/migrate.ts) **refuse to start** with missing, short, or default placeholder secrets (`change-me-*`, `dev-only-*`, `AdminPass123!`, `FanPass123!`).

1. **Export or configure strong production variables in `.env`:**
   - `JWT_SECRET` — at least **32 characters**, unique random string
   - `SEED_ADMIN_PASSWORD` — at least **12 characters**
   - `SEED_FAN_PASSWORD` — at least **12 characters**
   - Optional: `GEMINI_API_KEY`, `LLM_FALLBACK_*`, `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT`, `SITE_ADDRESS` (defaults to `:80` for local HTTP; set to your domain e.g. `live.example.com` for automatic HTTPS).

2. **Build and launch the full stack:**
   ```bash
   docker compose up -d --build
   ```

3. **Verify health:**
   ```bash
   curl -fsS http://127.0.0.1/api/health
   # {"status":"ok"}
   ```
   Open `http://127.0.0.1` in your browser.

---

## 4. Environment Variables Reference

All runtime variables are defined in [`.env.example`](.env.example), [`apps/server/src/config.ts`](apps/server/src/config.ts), and [`docker-compose.yml`](docker-compose.yml):

| Variable | Default (`.env.example` / Compose) | Constraints & Notes |
|---|---|---|
| `NODE_ENV` | `development` (`production` in Compose) | Controls strict secret validation and `Secure` auth cookie flag. |
| `PORT` | `4000` | HTTP/WS port inside `api-1` / `api-2` (`1–65535`). |
| `DATABASE_URL` | `postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz` | Must start with `postgres://` or `postgresql://`. |
| `REDIS_URL` | `redis://localhost:6379` | Must start with `redis://` or `rediss://`. |
| `JWT_SECRET` | `change-me-to-a-long-random-secret` | **Required `>= 32` chars** in `production`; disallowed placeholder strings are rejected. |
| `SEED_ADMIN_PASSWORD` | `change-me-admin-12chars` | **Required `>= 12` chars** in `production`; used for `admin@krikbuzz.local`. |
| `SEED_FAN_PASSWORD` | `change-me-fan-12chars` | **Required `>= 12` chars** in `production`; used for `fan@krikbuzz.local`. |
| `MODERATION_FAIL_MODE` | `local-fallback` | `'local-fallback'` allows messages passing local deterministic checks when LLM moderation is unconfigured/unreachable; `'strict'` returns HTTP `503` if LLM moderation cannot complete. |
| `GEMINI_API_KEY` | `""` (empty) | Optional Google Gemini key for live ball commentary, innings summaries, Ask the Match, and Stage-2 moderation. |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Gemini model ID used by `createAIClient`. |
| `LLM_FALLBACK_URL` | `""` (empty) | Optional OpenAI-compatible chat completions URL (e.g., Groq) used if Gemini fails or is unset. |
| `LLM_FALLBACK_KEY` | `""` (empty) | Bearer key for `LLM_FALLBACK_URL`. |
| `LLM_FALLBACK_MODEL` | `llama-3.1-8b-instant` (`@cf/meta/llama-3.1-8b-instruct-fast` in `.env.example`) | Model ID sent to `LLM_FALLBACK_URL` (OpenAI-compatible). |
| `AI_COMMENTARY_MODE` | `all` | `'all'` invokes AI commentary on every ball (default); `'high-signal'` limits LLM commentary calls to wickets, 4s, 6s, and over-end to throttle free-tier RPM. |
| `SIM_INTERVAL_MS` | `2500` | Simulator cadence in milliseconds (`500–3000`; live VM runs `2500`). |
| `VAPID_PUBLIC_KEY` | `""` (empty) | Optional VAPID public key (`npx web-push generate-vapid-keys`) for Web Push wicket alerts (`B2`). |
| `VAPID_PRIVATE_KEY` | `""` (empty) | Optional VAPID private key paired with `VAPID_PUBLIC_KEY`. |
| `VAPID_SUBJECT` | `mailto:admin@krikbuzz.local` | Contact URI for Web Push VAPID claims. |
| `PUSH_ALLOWED_HOSTS` | `""` (empty) | Optional comma-separated exact or `*.suffix` hosts appended to the default Web Push SSRF allowlist (`fcm.googleapis.com`, `updates.push.services.mozilla.com`, `wpush.opera.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`, `*.push.apple.com`, `*.push.samsungosp.com`). |
| `COOKIE_SECURE` | `false` in Compose (`true` in prod if unset) | Controls the `Secure` flag on the `kb_token` `HttpOnly` auth cookie (`false` matches local HTTP `:80`; set `true` when serving HTTPS via `SITE_ADDRESS`). |
| `CORS_ORIGINS` | `""` (empty) | Optional comma-separated allowed CORS origins (`origin: false` in production when empty). |
| `INSTANCE_ID` | `api-1` / `api-2` (or `HOSTNAME`) | Log prefix identifying the API replica. |
| `SITE_ADDRESS` | `:80` | Caddy site address (`:80` for local HTTP, or your domain name for automatic HTTPS). |
| `HTTP_PORT` / `HTTPS_PORT` | `80` / `443` | Host ports published by `caddy` in `docker-compose.yml`. |
| `POSTGRES_HOST_PORT` / `REDIS_HOST_PORT` | `5432` / `6379` | Host port overrides for `docker-compose.dev.yml`. |

---

## 5. Evaluator & Human Walkthrough Guide

### Seeded Accounts
Startup migrations ([`apps/server/src/db/migrate.ts`](apps/server/src/db/migrate.ts)) idempotently seed the `demo` match (`IND` vs `AUS`, **20 overs per innings — T20**) and two accounts:

| Role | Email | Password |
|---|---|---|
| **Admin** | `admin@krikbuzz.local` | `SEED_ADMIN_PASSWORD` (default `AdminPass123!` in dev if unset; live production password is intentionally not published in this public repo — run locally with your own `.env` to test admin `/simulate`) |
| **Fan** | `fan@krikbuzz.local` | `SEED_FAN_PASSWORD` (default `FanPass123!` in dev if unset; or use one-click **Demo Fan Login** in UI) |

### Step-by-Step Walkthrough

1. **Live Feed (`Live` tab):**
   - Open the app. The sticky scoreboard header immediately displays the live score, overs, current run rate (`CRR`), target/runs needed in Innings 2, recent delivery pills, and `LIVE` connection badge.
   - New deliveries arrive every **2.5s** from `simulator`. Each ball renders immediately (using deterministic text while `commentary` is `null`), then upgrades seamlessly when the async `ball_commentary` patch arrives (every ball when `AI_COMMENTARY_MODE=all`, or high-signal balls — wickets, 4s, 6s, over-end — when `AI_COMMENTARY_MODE=high-signal`).
   - At the end of an innings, a highlighted **Innings AI Highlights** card displays 3 grounded bullet points (`G2`).

2. **Reconnect Replay (`?since=<seq>`):**
   - Open DevTools → Network → Offline (or toggle Wi-Fi briefly) for 6–8 seconds, then go back online.
   - `useMatchSocket` transitions `RECONNECTING` → `LIVE`, reconnects to `/ws?matchId=demo&since=<lastSeq>`, and replays every missed ball in exact `seq` order with zero gaps.

3. **Scorecard (`Scorecard` tab):**
   - Inspect both `IND — Innings 1` and `AUS — Innings 2` batting (`R`, `B`, `4s`, `6s`, `SR`, dismissal text) and bowling (`O`, `R`, `W`, `Econ`) tables computed identically across REST and WebSocket updates.

4. **Per-Over Predictions & Leaderboard (`Predict` tab):**
   - Click **Sign In** → **Demo Fan Login** (no password typing needed for fan testing).
   - Select `0-5 runs`, `6-10 runs`, or `11+ runs` for the upcoming `nextPredictableOver`.
   - Trying to predict an over after its first ball lands returns HTTP `409` (`Predictions locked`). When the over completes (6th legal ball or innings close), `scoreCompletedOver` awards **10 pts** (exact bucket), **3 pts** (adjacent bucket), or **0 pts** and broadcasts `leaderboard_update`.

5. **Rate-Limited & AI-Moderated Chat (`Chat` tab):**
   - Send cheering messages (`"Great yorker!"`).
   - **Moderation (`422`):** Send profanity, abuse, repeated character spam (12+ identical chars), or multiple URLs — blocked immediately with HTTP `422`.
   - **Rate limit (`429`):** Send 6 valid messages within 10 seconds — the 6th is rejected with HTTP `429 Rate limit exceeded: max 5 messages per 10 seconds`.

6. **Grounded "Ask the Match" & Voice (`Ask AI` tab, `B3`):**
   - Ask `"Who is the top scorer?"`, `"What is the current score?"`, or `"Who is the leading bowler?"` — answers use only live `MatchSnapshot` numbers.
   - Ask an out-of-scope question like `"What is the weather?"` or `"Who won the 2023 World Cup?"` — safely refused.
   - In Chromium/Edge/Safari, click the **microphone button** to speak a question via the Web Speech API (`B3`).

7. **Offline PWA Scorecard (`B1`):**
   - Build/run via Caddy (`docker compose up`) or `vite preview` so the Service Worker registers.
   - Once loaded, switch DevTools to **Offline** and reload — the Workbox precached app shell loads and displays the persisted `localStorage` scorecard with `Offline Cache (Xm ago)` (`Stale` after 15 minutes).

8. **Wicket Web Push (`B2`):**
   - Generate VAPID keys (`npx web-push generate-vapid-keys`), set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` in `.env`, and serve over `localhost` or HTTPS.
   - Click **Wicket Alerts** in the top navbar and grant notification permission; subsequent wickets push native browser notifications via `sw.ts`.

9. **Admin Simulate Controls:**
   - Sign out and sign in as `admin@krikbuzz.local`.
   - An amber **Admin Controls** bar appears above the tabs with **Simulate Ball**, **Simulate 6**, and **Simulate Wicket** buttons (plus `POST /api/matches/demo/simulate` supports custom `runs`, `isWicket`, `extraType`, `wicketKind`, and `dismissedEnd`).

---

## 6. API & WebSocket Contract Summary

### HTTP Endpoints

| Method & Path | Auth | Request Body / Query | Responses |
|---|---|---|---|
| `GET /api/health` | Public | — | `200 { "status": "ok" }` |
| `POST /api/auth/signup` | Public | `{ email, password, name }` | `201 { token, user }`; `400` invalid; `409` duplicate email |
| `POST /api/auth/login` | Public | `{ email, password }` | `200 { token, user }`; `401` invalid credentials |
| `POST /api/auth/demo-fan` | Public | — | `200 { token, user }` for `fan@krikbuzz.local` |
| `POST /api/auth/logout` | Public | — | `200 { ok: true }` (clears `kb_token` cookie) |
| `GET /api/auth/me` | Bearer or `kb_token` cookie | — | `200 { user }`; `401` unauthenticated |
| `GET /api/matches` | Public | — | `200 { matches }` with computed `scorecard`, `currentCycle`, `currentInnings`, `nextSeq` |
| `GET /api/matches/:id/balls` | Public | `?since=<seq>` (default `0`) | `200 { balls }` (`seq > since`, or current cycle when `since=0`) |
| `POST /api/matches/:id/predictions` | Authenticated | `{ innings, over, bucket }` (`0-5`\|`6-10`\|`11+`) | `201 { prediction }`; `400` invalid; `409` locked or duplicate |
| `GET /api/matches/:id/leaderboard` | Public | `?cycle=<n>` (optional) | `200 { leaderboard: [{ userId, name, points, exactHits }] }` |
| `GET /api/matches/:id/chat` | Public | — | `200 { messages }` (latest 50) |
| `POST /api/matches/:id/chat` | Authenticated | `{ text }` | `201 { message }`; `422` moderated; `429` >5/10s; `503` strict AI unavailable |
| `POST /api/matches/:id/ask` | Public (rate-limited `120/min`) | `{ question }` | `200 { answer, grounded }`; `400` invalid; `429` rate-limited |
| `POST /api/matches/:id/simulate` | Admin (`role: 'admin'`) | Optional `{ runs?, isWicket?, extraType?, wicketKind?, dismissedEnd? }` | `201 { ball, cycle, scorecard }`; `401`; `403` |
| `GET /api/push/public-key` | Public | — | `200 { publicKey }` |
| `POST /api/push/subscribe` | Optional Auth | `{ endpoint, keys: { p256dh, auth } }` | `201 { ok: true }` |

### WebSocket Protocol (`/ws?matchId=<id>&since=<seq>`)

- **Outbound Server Frames:**
  - `{ "type": "ball", "seq": <int>, ...ballFields, "scorecard"?: MatchScorecard }` (`scorecard` attached on live events)
  - `{ "type": "ball_commentary", "matchId": "<id>", "seq": <int>, "commentary": "...", "commentarySource": "ai" | "template" }`
  - `{ "type": "chat_message", "matchId": "<id>", "message": { id, userId, userName, text, createdAt } }`
  - `{ "type": "leaderboard_update", "matchId": "<id>", "leaderboard": [...] }`
  - `{ "type": "innings_summary", "matchId": "<id>", "innings": 1|2, "highlights": [string, string, string] }`
- **Lifecycle Safeguards:** Unknown `matchId` closes with `4004`; server sends `ping` every `25s` and terminates unresponsive sockets or slow consumers exceeding `1 MiB` `bufferedAmount`.

---

## 7. Testing & Load Verification (Vitest + Grafana k6)

### Unit & Integration Contract Tests (Vitest)
With PostgreSQL and Redis running (`docker compose -f docker-compose.dev.yml up -d`):

```bash
npm test
npm run build
```

All **14 test files (69 tests)** run against real domain logic, PostgreSQL transactions, Redis Pub/Sub, and HTTP/WS contracts (`apps/server/test/*.test.ts`).

### Load & Latency SLA Verification (Grafana k6)

1. **50-Fan `<1s` SLA & Reconnect Replay (`tests/k6/ws-50-sla.js`):**
   - Verifies 50 concurrent WebSocket VUs achieve `ball_fanout_ms` `p(95) < 1000 ms`, `seq_gaps` `count == 0`, and `?since=<lastSeq>` reconnect recovery.
   - Local k6 binary:
     ```bash
     k6 run -e BASE_HTTP=http://127.0.0.1 -e BASE_WS=ws://127.0.0.1 tests/k6/ws-50-sla.js
     ```
   - Via Docker (Linux):
     ```bash
     docker run --rm -i --network host -e BASE_HTTP=http://127.0.0.1 -e BASE_WS=ws://127.0.0.1 grafana/k6 run - < tests/k6/ws-50-sla.js
     ```
   - Via Docker (Windows / macOS Docker Desktop):
     ```bash
     docker run --rm -i --add-host=host.docker.internal:host-gateway -e BASE_HTTP=http://host.docker.internal -e BASE_WS=ws://host.docker.internal grafana/k6 run - < tests/k6/ws-50-sla.js
     ```

2. **Ramping Stress Test (`tests/k6/stress-scale.js`):**
   - Ramps `100 → 500 → 1000` VUs over 65 seconds against `/api/matches` and `/ws` (`http_req_failed rate < 0.05`):
     ```bash
     k6 run -e BASE_HTTP=http://127.0.0.1 -e BASE_WS=ws://127.0.0.1 tests/k6/stress-scale.js
     ```

---

## 8. Oracle Cloud Always Free VM Deployment Checklist

1. **Provision VM & Open OCI VCN Ingress:**
   - Launch an Ubuntu 22.04/24.04 instance (`VM.Standard.A1.Flex` or `VM.Standard.E2.1.Micro`).
   - In **OCI Console → Virtual Cloud Networks → Security Lists → Default Security List**, add **Ingress Rules** for:
     - Source `0.0.0.0/0`, IP Protocol `TCP`, Destination Port `80` (HTTP + ACME challenge)
     - Source `0.0.0.0/0`, IP Protocol `TCP`, Destination Port `443` (HTTPS + WSS)

2. **Open Ubuntu Host Firewall (`iptables` / `ufw`):**
   > Oracle Ubuntu images ship with default `iptables` `REJECT` rules that block `80`/`443` even when OCI Security Lists allow them.
   ```bash
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
   sudo netfilter-persistent save
   # If ufw is enabled:
   # sudo ufw allow 80/tcp && sudo ufw allow 443/tcp
   ```

3. **Install Docker & Compose Plugin:**
   ```bash
   curl -fsSL https://get.docker.com | sudo sh
   sudo usermod -aG docker $USER
   newgrp docker
   ```

4. **Point DNS & Enable Automatic HTTPS via Caddy:**
   - Create an `A` record pointing your domain (e.g., `krikbuzz.example.com`) to the VM's public IP.
   - Clone the repository and create `.env` with strong production secrets plus:
     ```dotenv
     SITE_ADDRESS=krikbuzz.example.com
     COOKIE_SECURE=true
     ```
   - Launch the stack:
     ```bash
     docker compose up -d --build
     ```
   - Caddy automatically provisions and renews Let's Encrypt TLS certificates for `https://krikbuzz.example.com` and upgrades `/ws` to `wss://`.

---

## 9. AI Usage & Verification Log

### AI Development Usage Log (How AI Assisted Building This Repo)
- **Tools used:** Antigravity agent (Gemini-powered coding assistant) for planning, iterative implementation, debugging, and verification; `image-generator` subagent for local stadium hero and team crest assets (`apps/web/public/images/`).
- **What AI generated:** Initial monorepo scaffolding, Vitest suites, cricket state machine, Redis/WS replay plumbing, React/Tailwind UI components, Docker Compose/Caddy config, k6 and Node WebSocket SLA scripts, and documentation drafts.
- **What went wrong & what was caught/fixed:**
  1. **Wrong default Gemini model (`gemini-2.5-flash` → `404`):** Caught during live API testing and switched to `gemini-3.5-flash-lite` with `gemini-3.1-flash-lite` failover and a `60s` per-model `429` cooldown.
  2. **Clipped AI output accepted as valid:** Live checks caught truncated sentences (`finishReason != STOP`) passing numeric validation because they contained no numbers. Fixed by rejecting non-`STOP` responses and unpunctuated output, falling back to templates.
  3. **Moderation gaps & false positives:** Live chat testing revealed spaced obfuscation and explicit terms slipping past the initial blocklist; expanded Stage-1 rules and bumped Stage-2 LLM moderation timeout to `3.5s` with `moderation.test.ts` regression tests.
  4. **Ask typo routing & cycle-rollover bugs:** Fixed `who would win` refusal, `\bscore\b` boundary matching, `lastSix`/`lastFour`/`lastWicket` tracking, and removed `previousCycle` fallback so answers always reflect the live cycle.
  5. **Docs drift:** Caught and aligned `/ask` rate limit (`120/min`), T20 match format, and `gemini-3.5-flash-lite` diagram labels.
- **Known limitation (honesty note):** `isGroundedAnswer` checks that every numeric token in the LLM's reply appears *somewhere* in the `MatchSnapshot`; it does not yet perform full entity-to-number fact binding, so a swapped player/stat pair could theoretically pass.

### In-App AI Guardrails & Grounding
- **Non-Blocking Ball Commentary (`M6a`):** Deliveries persist and broadcast with `commentary: null` first so LLM latency never impacts the `<1s` delivery SLA. By default (`AI_COMMENTARY_MODE=all`), every ball invokes the configured AI client asynchronously; operators can set `AI_COMMENTARY_MODE=high-signal` to restrict LLM calls to wickets, 4s, 6s, and over-end. LLM timeouts or unconfigured clients fall back immediately to deterministic cricket templates.
- **Strictly Grounded Q&A (`M6b`):** `buildMatchSnapshot` aggregates verified stats from PostgreSQL for the **current live cycle only** (no `previousCycle` fallback). The LLM classifies match relevance first using a compact T20 payload (`buildCompactAskPayload`) with a strict refusal prompt for unrelated/generic questions; `isGroundedAnswer` validates every numeric token against numbers present in `MatchSnapshot` (falling back to the deterministic engine with typo normalization, fuzzy surname matching, and `OUT_OF_SCOPE_PATTERN` on any mismatch or LLM outage).
- **Two-Stage Chat Moderation (`M5`):** Fast deterministic blocklist/NSFW/flood checks run before consuming a user's Redis rate-limit slot or LLM quota; LLM moderation (`3.5s` timeout) runs only on rate-limit-approved messages, honoring `MODERATION_FAIL_MODE` (`local-fallback` vs `strict`).

### Engineering Verification Log
- Built via Test-Driven Development (TDD) with red/green verification across **14 Vitest suites (69 tests)** covering scoring math, prediction locking/scoring, moderation, grounding, Redis Pub/Sub, zero-gap WS replay, AI failover, and HTTP/WS integration contracts.
- Verified with `npm test`, TypeScript + Vite production builds (`npm run build`), clean-room multi-container Docker Compose verification (`api-1`, `api-2`, `simulator`, `caddy`, `postgres`, `redis`), Grafana k6 `50/1,000/5,000`-VU Oracle VM benchmarks, and [`tests/ws-50-external.mjs`](tests/ws-50-external.mjs) (50-client external TLS WebSocket SLA probe: `avg 24ms` / `max 30ms` fan-out spread, `0` gaps — runnable without `k6` via `node tests/ws-50-external.mjs`).
