# Krikbuzz Live — System Architecture & Scaling Design

This document details the production topology, PostgreSQL schema and cycle-rollover invariants, zero-gap WebSocket replay protocol, AI grounding/moderation pipelines, and a 100,000-fan scaling bottleneck analysis.

---

## 1. System Topology

```mermaid
flowchart TD
    Fan["Fans / PWA Browsers / k6"] -->|"HTTPS / WSS :80,:443"| Caddy["Caddy 2 Reverse Proxy<br/>(TLS + Static /srv/web + Round-Robin LB)"]
    Caddy -->|"/api/* & /ws*"| Api1["api-1 (Express + ws)<br/>Stateless Replica"]
    Caddy -->|"/api/* & /ws*"| Api2["api-2 (Express + ws)<br/>Stateless Replica"]
    Api1 -->|"pg Pool (max 20)"| Pg[("PostgreSQL 16<br/>Authoritative Source of Truth")]
    Api2 -->|"pg Pool (max 20)"| Pg
    Sim["simulator Worker<br/>(2.5s Demo Loop)"] -->|"emitBall FOR UPDATE"| Pg
    Api1 <-->|"PSUBSCRIBE match:*:events<br/>+ ZSET Rate Limit"| Redis[("Redis 7<br/>Pub/Sub + Sliding Window")]
    Api2 <-->|"PSUBSCRIBE match:*:events<br/>+ ZSET Rate Limit"| Redis
    Sim -->|"PUBLISH match:*:events"| Redis
    Api1 -.->|"Optional HTTPS"| AI["Gemini 3.5 Flash Lite /<br/>OpenAI-Compatible Fallback"]
    Api2 -.->|"Optional HTTPS"| AI
    Sim -.->|"Optional HTTPS + VAPID"| AI
```

### Component Isolation
- **Single-Writer Simulation:** Only the `simulator` container runs the `2.5s` `demo` match loop (`apps/server/src/simulator.ts`), preventing duplicate balls when scaling API servers horizontally.
- **Advisory-Locked Startup (`88421`):** `api-1`, `api-2`, and `simulator` all call `runMigrationsAndSeed(pool)` on boot, serialized by PostgreSQL `pg_advisory_lock(88421)` so concurrent startups never race on `CREATE TABLE` or seed inserts.
- **Shared-Nothing API Replicas:** `api-1` and `api-2` hold zero authoritative match state in memory; any replica can serve REST requests or terminate any WebSocket connection.

---

## 2. PostgreSQL Data Model & `demo` Cycle Rollover Invariant

Schema defined in [`apps/server/src/db/migrations/001_init.sql`](apps/server/src/db/migrations/001_init.sql) and [`apps/server/src/db/migrations/002_commentary_source.sql`](apps/server/src/db/migrations/002_commentary_source.sql):

### 2.1 Tables & Constraints

1. **`users`**
   - `id UUID PRIMARY KEY`
   - `email TEXT UNIQUE NOT NULL`
   - `password_hash TEXT NOT NULL` (`salt:scrypt_hex`)
   - `name TEXT NOT NULL`
   - `role TEXT NOT NULL CHECK (role IN ('fan', 'admin')) DEFAULT 'fan'`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`

2. **`matches`**
   - `id TEXT PRIMARY KEY` (includes seeded `'demo'`)
   - `title TEXT NOT NULL`, `team_a TEXT NOT NULL`, `team_b TEXT NOT NULL`
   - `overs_limit INT NOT NULL` (`20` for `'demo'` T20)
   - `status TEXT NOT NULL CHECK (status IN ('live', 'completed')) DEFAULT 'live'`
   - `current_cycle INT NOT NULL DEFAULT 1`
   - `current_innings INT NOT NULL DEFAULT 1`
   - `target_runs INT NULL`
   - `next_seq INT NOT NULL DEFAULT 0`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`

3. **`balls`**
   - `id BIGSERIAL PRIMARY KEY`
   - `match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE`
   - `cycle INT NOT NULL`, `seq INT NOT NULL`
   - `innings INT NOT NULL CHECK (innings IN (1, 2))`
   - `over_num INT NOT NULL`, `ball_in_over INT NOT NULL`, `is_legal BOOLEAN NOT NULL`
   - `runs_bat INT NOT NULL`, `extras INT NOT NULL`
   - `extra_type TEXT NOT NULL CHECK (extra_type IN ('none', 'wide', 'noball', 'bye', 'legbye'))`
   - `total_runs INT NOT NULL`
   - `is_wicket BOOLEAN NOT NULL DEFAULT false`, `wicket_kind TEXT NULL`, `dismissed_player TEXT NULL`
   - `striker TEXT NOT NULL`, `non_striker TEXT NOT NULL`, `bowler TEXT NOT NULL`
   - `commentary TEXT NULL`, `commentary_source TEXT NULL CHECK (commentary_source IN ('ai', 'template'))` (added in `002_commentary_source.sql`), `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - **Constraints & Indexes:** `UNIQUE (match_id, seq)` and `idx_balls_match_cycle_seq ON balls (match_id, cycle, innings, over_num, seq)`.

4. **`predictions`**
   - `id UUID PRIMARY KEY`
   - `match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE`
   - `cycle INT NOT NULL`
   - `user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
   - `innings INT NOT NULL CHECK (innings IN (1, 2))`, `over_num INT NOT NULL`
   - `bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+'))`
   - `points_awarded INT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - **Constraint:** `UNIQUE (match_id, cycle, user_id, innings, over_num)`

5. **`chat_messages`**
   - `id UUID PRIMARY KEY`
   - `match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE`
   - `user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
   - `user_name TEXT NOT NULL`, `text TEXT NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - **Index:** `idx_chat_match_created ON chat_messages (match_id, created_at DESC)`.

6. **`push_subscriptions`**
   - `id UUID PRIMARY KEY`
   - `user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL`
   - `endpoint TEXT UNIQUE NOT NULL`, `p256dh TEXT NOT NULL`, `auth TEXT NOT NULL`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`

### 2.2 Monotonic `next_seq` & `demo` Cycle Rollover Invariant
Implemented in [`apps/server/src/services/ballService.ts`](apps/server/src/services/ballService.ts):
- Every delivery acquires a session-level `pg_advisory_lock(hashtext('emit:' + matchId))` and runs inside `BEGIN ... SELECT ... FROM matches WHERE id = $1 FOR UPDATE`, keeping commit order and `bus.publish` order identical across replicas (with a `1500ms` publish timeout so a stalled Redis connection cannot pin the lock or PG client).
- `seq = m.next_seq + 1` is assigned atomically under the row lock, guaranteeing strictly monotonic, gap-free `seq` even if an admin triggers `/simulate` concurrently with `simulator`.
- When `plan.completesMatch` is true (Innings 2 finishes):
  - `current_cycle` increments (`current_cycle + 1`), `current_innings` resets to `1`, and `target_runs` resets to `NULL`.
  - **`next_seq` NEVER resets**, so reconnecting clients holding `?since=<seq>` continue receiving deliveries seamlessly across cycle boundaries.
  - **Bounded Retention (`current_cycle - 100`):** On cycle rollover, `DELETE FROM balls WHERE match_id = $1 AND cycle < $2` (`cycle - 100`) prunes old cycles while preserving ~4+ hours of history at a `2.5s` cadence for long-disconnected clients.
- Predictions acquire `SELECT ... FROM matches WHERE id = $1 FOR SHARE` before checking if `balls` already contains any row for `(match_id, current_cycle, innings, over_num)`, eliminating any check-then-insert race with `emitBall`'s `FOR UPDATE`.

---

## 3. Zero-Gap WebSocket Replay Protocol

Implemented in [`apps/server/src/realtime/wsHub.ts`](apps/server/src/realtime/wsHub.ts) and [`apps/web/src/hooks/useMatchSocket.ts`](apps/web/src/hooks/useMatchSocket.ts):

```mermaid
sequenceDiagram
    participant C as Client Browser
    participant W as WS Hub (api-1/api-2)
    participant B as RedisEventBus
    participant DB as PostgreSQL

    C->>W: Connect /ws?matchId=demo&since=S
    Note over W: Set replaying = true, liveBuffer = [], lastSentSeq = S
    W->>B: bus.subscribe("demo", handler) BEFORE any DB await
    W->>DB: BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY
    W->>DB: SELECT current_cycle FROM matches WHERE id='demo'
    alt Match unknown
        W-->>C: Close 4004 ("Match not found")
    else Match exists
        alt S > 0
            W->>DB: SELECT balls WHERE match_id='demo' AND seq > S ORDER BY seq ASC
        else S == 0
            W->>DB: SELECT balls WHERE match_id='demo' AND cycle = current_cycle ORDER BY seq ASC
        end
        DB-->>W: Snapshot rows
        W->>DB: COMMIT
        par Concurrent live balls during replay
            B-->>W: Live ball event
            W->>W: liveBuffer.push(event)
        end
        loop For each snapshot row
            W-->>C: Send ball (update lastSentSeq)
        end
        loop For each buffered event
            W-->>C: Send only if seq > lastSentSeq
        end
        Note over W: liveBuffer.length = 0; replaying = false
        B-->>W: Subsequent live events
        W-->>C: Forward immediately (dedup seq <= lastSentSeq)
        opt Client detects seq > lastSeq + 1
            C->>W: GET /api/matches/demo/balls?since=lastSeq
        end
    end
```

### Why This Guarantees Zero Gaps & Zero Duplicates
1. **Subscribe-Before-Snapshot:** Subscribing to the match bus before any `await pool.connect()` guarantees no live event published during connection setup or DB snapshot execution is lost.
2. **Consistent Snapshot:** `REPEATABLE READ READ ONLY` ensures `current_cycle` and the `balls` query read from the same MVCC snapshot, preventing skipped balls if a cycle rolls over mid-query.
3. **Deduplicated Flush:** `lastSentSeq` rejects any buffered or live event whose `seq` was already emitted from the snapshot.
4. **Client HTTP Catch-Up:** If transient Redis Pub/Sub loss drops an event while the WebSocket stays open, `useMatchSocket` detects `ball.seq > lastSeqRef.current + 1` and immediately fetches `GET /api/matches/:id/balls?since=<gapStart>`.
5. **Backpressure & Heartbeat:** Pings run every `25s` (terminating unresponsive sockets), and any socket exceeding `1 MiB` `bufferedAmount` is terminated to protect API memory.

---

## 4. AI Grounding, Non-Blocking Commentary & Moderation Architecture

### 4.1 Non-Blocking Commentary, Viewer-Aware Gating & High-Signal Mode
- `emitBall` commits the ball to PostgreSQL and calls `bus.publish(matchId, { type: 'ball', ..., scorecard })` **before** invoking `onBallCreated` (`enqueueBallCommentary`). Clients receive deliveries in `<50ms` with `commentary: null`—an LLM outage or 4s timeout never delays live score updates.
- `enqueueBallCommentary` persists `commentary_source` (`'ai'` | `'template'`) on every ball, rejects AI outputs shorter than 12 chars or missing terminal punctuation (`.!?`), and supports `AI_COMMENTARY_MODE=high-signal` (calling the LLM on wickets, 4s, 6s, and end-of-over) as well as a Redis viewer-aware gate (`match:<id>:active_viewer`: TTL `90s` refreshed on WS connect/`pong` heartbeats, and `180s` for `demo` on HTTP `GET /api/matches*` reads) so zero LLM quota is wasted while no viewers are active.
- `createAIClient` tries Gemini (`gemini-3.5-flash-lite` → `gemini-3.1-flash-lite` on `429` with a `60s` per-model cooldown skip) before trying `LLM_FALLBACK_URL` (any OpenAI-compatible endpoint such as Cloudflare Workers AI or Groq) and deterministic templates.

### 4.2 Strictly Grounded "Ask the Match" & Innings Summaries
- **`buildMatchSnapshot`:** Queries PostgreSQL for the **current live cycle's** balls only (no `previousCycle` fallback) and computes the authoritative `MatchScorecard`, `topScorer`, `topBowler`, `lastSix`, `lastFour`, `lastWicket`, and `totalBallsRecorded`.
- **LLM-First Classification with Compact Payload:** Sends a compact T20 snapshot (`buildCompactAskPayload`) to the LLM first so heavy typos and phrasing are handled natively, with a strict refusal prompt for unrelated/generic questions.
- **Post-Generation Numeric Grounding Guard (`isGroundedAnswer`):** Requires terminal punctuation (`.!?`), extracts every numeric token (`\b\d+(?:\.\d+)?\b`) from the LLM response, and verifies each exists in `JSON.stringify(snapshot)` (or basic cricket constants `{1, 2, 4, 6}`). Any hallucinated number triggers a silent fallback to `deterministicAnswer(question, snapshot)`. *(Known limitation: numeric-only matching does not yet bind numbers to specific entities, so a swapped player/stat pair could theoretically pass.)*
- **Deterministic Outage Fallback:** Handles `OUT_OF_SCOPE_PATTERN` (`weather`, `who would/will win`, `centuries`, `career`, etc.), typo normalization + Levenshtein surname matching, `best player from each team`, and `last six/four/wicket` strictly from the live DB snapshot.
- **Innings Summary (`G2`):** Summarizes `innings`, `runs`, `wickets`, `overs`, `runRate`, `topBatter`, and `topBowler` in JSON mode (`3` bullets), with a 3-bullet deterministic fallback if parsing fails or fewer than 3 bullets return.

### 4.3 Two-Stage Chat Moderation & Rate Limiting
Implemented in [`apps/server/src/routes/chat.ts`](apps/server/src/routes/chat.ts) and [`apps/server/src/services/moderationService.ts`](apps/server/src/services/moderationService.ts):
1. **Stage 1 (`moderateLocalChatText`):** Runs first (zero cost). Rejects empty text, 12+ repeated-character floods, multi-URL spam, explicit NSFW/profanity stems, obfuscated variants, and Hindi/English slurs with `422` **without** consuming the user's rate-limit slot or LLM quota.
2. **Sliding-Window Rate Limit (`createRedisRateLimiter`):** Atomic Redis Lua script (`ZREMRANGEBYSCORE` + `ZCARD` + `ZADD` + `PEXPIRE`) enforces `5` messages per `10,000 ms` per `(matchId, userId)` across `api-1` and `api-2`, returning `429`.
3. **Stage 2 (`moderateWithLLM`):** Runs only on rate-limit-approved messages (`3.5s` timeout, JSON `{ allowed, reason }`), explicitly blocking hate speech, slurs, threats, profanity, sexual/explicit/NSFW content, harassment, or spam. When the LLM is unreachable or returns malformed JSON:
   - `MODERATION_FAIL_MODE=local-fallback` (default): permits messages that already passed Stage 1.
   - `MODERATION_FAIL_MODE=strict`: fails closed with HTTP `503`.

---

## 5. Verified Benchmarks & 100,000-Fan Scaling Analysis

### 5.1 Oracle Cloud Always Free VM Benchmarks (2 OCPUs ARM64, 11 GiB RAM)

| Run | Script & Target | Checks Passed | HTTP Failed | Latency / Fan-Out | Notes |
|---|---|---|---|---|---|
| **50 VUs (SLA)** | `tests/k6/ws-50-sla.js` (`http://caddy` / `ws://caddy`, AI active) | **`100.00%`** (`300/300`) | **`0.00%`** (`0/100`) | `ball_fanout_ms p(95)=19ms` (max `26ms`), `http_req_duration p(95)=66.19ms` | `seq_gaps=0`, `reconnect_recovered=200` |
| **1,000 VUs** | `tests/k6/stress-scale.js` (`https://krickbizz.duckdns.org` real TLS) | **`100.00%`** (`5,910/5,910`) | **`0.00%`** (`0/2,955`) | `http_req_duration p(95)=569.85ms`, `ws_connecting p(95)=1.30s` | `166,885` WS msgs (`2,232/s`), `117 MB` |
| **5,000 VUs** | `stress-5000.js` (`https://krickbizz.duckdns.org` real TLS, peak `4,833`) | **`99.92%`** (`10,979/10,987`) | **`0.18%`** (`13/7,123`) | `http_req_duration p(95)=8.17s` (med `605ms`), `ws_connecting p(95)=33.16s` | `445,306` WS msgs (`4,241/s`), `325 MB` |

> **Benchmark caveats (honest floor, not ceiling):**
> - Both the `1,000-VU` and `5,000-VU` `k6` generators ran **on the same 2-core VM** as Caddy, `api-1`, `api-2`, PostgreSQL, Redis, and `simulator`, so CPU saturation appears earlier than it would with external clients.
> - Every socket connected with `since=0` (full replay), which is heavier than normal reconnects sending their last `seq`.
> - **What breaks first at 100k fans:** **Per-socket CPU for WebSocket connect and replay first**, then PostgreSQL on reconnect storms — mitigated by gap-query coalescing (`inflightGapQueries`), Redis Pub/Sub, short-lived caching, and adding stateless API instances behind Caddy.

Scaling from the current 2-instance setup (`~1k–5k` concurrent fans) to **100,000 concurrent fans** on a single match exposes five concrete bottlenecks:

| Bottleneck | Root Cause at 100k Concurrent Fans | Mitigation Strategy | Architectural Trade-Off |
|---|---|---|---|
| **1. Node.js `ws` Socket Memory, Event Loop & JSON Serialization** | 100k TLS/WS connections on 2 Node processes (~50k sockets each) consume multi-GB RAM (`~30–60 KB`/socket + TLS buffers) and spend tens of milliseconds per ball serializing identical JSON strings 100k times. | **Shard WS edge gateways** (e.g., 10–20 lightweight WS fan-out pods or uWebSockets.js / Rust / Go WS edge nodes) + **serialize each broadcast payload once** before the socket send loop, and offload TLS to L4/L7 edge proxies. | Adds container/deployment complexity and requires health-checked service discovery instead of a fixed 2-replica Compose list. |
| **2. Single-Channel Redis Pub/Sub Fan-Out** | Redis Pub/Sub is single-threaded; pushing every ball, commentary patch, and high-frequency chat message across 20+ subscribers still scales well for small payloads, *unless* a single noisy match floods all replicas with chat events or slow consumers stall reads. | **Split Redis channels** (`match:<id>:balls` vs `match:<id>:chat`) and batch/throttle chat broadcasts (e.g., 200ms micro-batches) or use Redis Cluster sharded Pub/Sub (`SPUBLISH`/`SSUBSCRIBE`) by `matchId`. | Micro-batching chat adds up to `200ms` latency to chat messages (acceptable) to preserve `<1s` ball delivery SLA; sharded Pub/Sub requires Redis 7+ cluster mode. |
| **3. PostgreSQL Connection Pool & Reconnect Thundering Herd** | Each replica uses `pg.Pool({ max: 20 })`. If 100k clients reconnect simultaneously after a blip, 100k `GET /api/matches` + `/ws?since=` DB queries saturate Postgres CPU and connection slots (`40–100` connections). | Put **PgBouncer** (transaction pooling) in front of PostgreSQL, **cache `GET /api/matches`, `/balls`, and `/leaderboard` in Redis** with `1–2s` TTL or event-driven invalidation, and add **randomized jitter** to client WS reconnect backoff. | Short-lived Redis response caching introduces up to `1–2s` eventual consistency on REST cold loads while keeping live WS pushes strictly real-time. |
| **4. Over-Start Prediction Burst Writes** | Right before an over starts, tens of thousands of fans click `0-5` / `6-10` / `11+` simultaneously, issuing `FOR SHARE` + `INSERT INTO predictions` against PostgreSQL, causing row-lock contention with `emitBall`'s `FOR UPDATE`. | Validate over-open state via an **in-memory/Redis over-lock flag** (`match:<id>:locked_over`) updated on ball #1, buffer accepted predictions into **Redis Streams / Kafka**, and batch-upsert into PostgreSQL asynchronously; score completed overs via chunked batch updates. | Moves strict relational lock from synchronous Postgres transaction to Redis atomic state + async durability (small risk of unpersisted queued bets if Redis crashes without AOF `everysec`). |
| **5. Caddy Single-Node File Descriptors & Ephemeral Ports** | A single Caddy container hits Linux `ulimit -n` (`1024`/`65536`), kernel `somaxconn`, and ephemeral port limits (`~28k` outbound ports per upstream IP) long before 100k active WS tunnels. | Tune `nofile` (`>= 250000`), `net.core.somaxconn`, and `net.ipv4.ip_local_port_range`; place **multiple edge L4/L7 load balancers** (e.g., OCI Flexible Load Balancer / Anycast DNS / HAProxy) in front of horizontally scaled Caddy/WS edge nodes with multiple upstream pod IPs. | Requires multi-node cloud load balancing and OS kernel sysctl tuning beyond single-VM Docker Compose. |
