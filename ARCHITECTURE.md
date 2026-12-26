# Architecture: Krikbuzz Live

A single-origin, single-process Node.js match centre engineered for realtime correctness, explainability in a 20-minute walkthrough, and free-tier survival through `2027-01-31`.

---

## 1. System Diagram

```mermaid
flowchart TB
    Browser["Mobile / Desktop Browser\n(React SPA + Native WebSocket)"]
    Monitor["UptimeRobot Free\n(GET /api/health every 5-10 min)"]

    subgraph Render["Render Free Web Service (Singapore, Single Process)"]
        HTTP["http.Server (Single Origin)"]
        Express["Express REST API\n(server/routes.js, auth.js)"]
        Static["Static Frontend\n(dist/ built by Vite)"]
        WSHub["Native ws Hub\n(server/ws.js)"]
        Sim["T20 Simulator + Mutex\n(server/simulator.js)"]
        AI["AI & Moderation\n(server/ai.js, moderation.js)"]
    end

    Neon[("PostgreSQL\nNeon Free Tier\n(ap-southeast-1)")]
    Groq["Groq API\ngpt-oss-20b / gpt-oss-120b"]

    Browser -- "HTTPS REST (/api/*)" --> HTTP
    Browser -- "WSS (/ws?matchId=&since=)" --> HTTP
    Monitor -- "HTTPS GET /api/health" --> HTTP
    HTTP --> Express
    HTTP --> Static
    HTTP --> WSHub

    Sim -- "1. Transaction COMMIT\n(persist ball + settle overs)" --> Neon
    Sim -- "2. Broadcast after COMMIT" --> WSHub
    Sim -. "3. Async event-priority\n(non-blocking)" .-> AI
    Express --> Neon
    Express --> AI
    WSHub -- "Replay balls (seq > since)" --> Neon
    AI -- "Fallback on 429/timeout" --> Groq
```

---

## 2. Data Model (PostgreSQL)

All tables are created idempotently on startup in [server/db.js](./server/db.js):

- **`users`**: `id`, `email` (`UNIQUE`), `password_hash` (bcrypt cost 10, never returned), `name`, `role` (`'fan' | 'admin'`), `created_at`.
- **`matches`**: `id` (`'demo'`), `cycle_number`, `team_a`, `team_b`, `batting_team`, `bowling_team`, `innings` (`1 | 2`), `status` (`'live' | 'innings_break' | 'completed'`), `target_runs`, `runs`, `wickets`, `legal_balls`, `last_seq` (**permanent monotonic high-water mark — never resets**), `result_text`, `phase_until`, `sim_state` (`JSONB` storing rosters, batter/bowler indices, stats, innings-1 snapshot), `updated_at`.
- **`balls`**: append-only delivery log with `UNIQUE (match_id, seq)`, `cycle_number`, `innings`, `over_num` (`1..20`), `ball_num` (`1..6`, clamped `>= 1` on opening-ball extras), `batsman`, `bowler`, `runs_off_bat`, `extras_type` (`'wide' | 'no-ball' | NULL`), `extras_runs`, `is_legal`, wicket fields, score snapshot (`score_runs`, `score_wickets`, `score_overs`), `commentary`, `commentary_source` (`'template' | 'ai'`), `created_at`.
- **`predictions`**: `user_id`, `match_id`, `cycle_number`, `innings`, `over_num`, `bucket` (`'0-5' | '6-10' | '11+'`), `actual_runs`, `points_awarded` (`10` or `0`), `settled` (`boolean`), `status` (`'pending' | 'won' | 'lost' | 'void'`), `created_at`. Enforced by **`UNIQUE (user_id, match_id, cycle_number, innings, over_num)`**.
- **`chat_messages`**: `id`, `match_id`, `user_id`, `user_name`, `text` (`1..500` chars), `moderated` (`boolean`, always `true` for stored rows — blocked messages are never inserted or broadcast), `moderation_note` (`'local-only' | 'local+ai' | 'local-only-failopen'`), `created_at`.
- **`innings_summaries`** (G2): `match_id`, `cycle_number`, `innings`, `highlights` (JSONB array of 3 strings), `source` (`'ai' | 'template'`), `created_at`. Enforced by `UNIQUE (match_id, cycle_number, innings)`.

**Indexes**:
- `UNIQUE (match_id, seq)` on `balls` — fast `WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC` replay.
- `idx_balls_match_cycle_innings_over` on `balls (match_id, cycle_number, innings, over_num)` — fast prediction locking & over-runs summation.
- `idx_predictions_match_user` on `predictions (match_id, user_id)` — fast cumulative leaderboard aggregation.
- `idx_chat_match_created` on `chat_messages (match_id, created_at DESC)` — fast last-50 chat hydration.

---

## 3. WebSocket Replay Algorithm (Plain Words)

Implemented in [server/ws.js](./server/ws.js). The core goal is **zero gaps, zero duplicates, strictly ascending `seq`** even when a ball commits while a client is connecting:

1. **Buffer first, query second**: When a fan connects to `/ws?matchId=demo&since=42`, we immediately register the socket in that match's room with `state = 'replaying'`, `lastSentSeq = 42`, and an empty `pendingBuffer = []` **before** running any database query.
2. **Catch live commits safely**: While PostgreSQL fetches historical rows (`seq > 42`), any brand-new live ball (say ball `46`) that commits gets appended to `pendingBuffer` instead of jumping ahead of balls `43–45`.
3. **Replay in order**: Send every DB row in ascending `seq` order, updating `lastSentSeq` as each goes out (say `43, 44, 45`).
4. **Drain and deduplicate**: Sort `pendingBuffer` by `seq` and send only balls with `seq > lastSentSeq`. If ball `45` appeared in both DB and buffer, it is skipped the second time.
5. **Switch to live**: Clear `pendingBuffer` and set `state = 'live'`. Every subsequent ball goes straight out.

**Heartbeat & Slow-Client Guard**:
- Server sends a WebSocket `ping` every `25s`; any socket missing 2 consecutive pongs is terminated.
- Before calling `ws.send`, any socket with `bufferedAmount > 1 MB` is terminated so one stalled phone cannot delay fan-out to the remaining clients.

---

## 4. Simulator Design

Implemented in [server/simulator.js](./server/simulator.js):

- **State machine**:
  `live` (innings 1, up to 120 legal balls or 10 wickets) → `innings_break` (`10s` persisted in `phase_until`) → `live` (innings 2, `target_runs = inn1 + 1`) → `completed` (`15s` pause, `result_text` saved) → `live` (`cycle_number + 1`, swapped batting order, **`last_seq` never resets**).
- **Named fictional rosters**: `Mumbai Meteors` vs `Delhi Dynamos` (11 players each, 5 rotating bowlers; no bowler bowls consecutive overs).
- **Outcome weights**: `30%` dot, `31%` single, `10%` double, `2%` triple, `11%` four, `6%` six, `5%` wicket (`caught`/`bowled`/`lbw`/`run out`), `3%` wide (`+1` extra, illegal), `2%` no-ball (`+1` extra + `0/1/4` off bat, illegal).
- **Legal-ball accounting**: Wides and no-balls increase total runs without incrementing `legal_balls` or over progress. `ball_num` clamps via `Math.max(1, legalBalls % 6)` so opening-ball extras satisfy `CHECK (ball_num BETWEEN 1 AND 6)`.
- **Serialization & commit-first**: A promise-chain async mutex + `SELECT ... FOR UPDATE` ensures the 3-second timer and admin `POST /api/matches/:id/simulate` never collide or duplicate `seq`. Broadcast happens **only after `COMMIT`**.
- **Restart recovery**: On boot (including after a Render restart or sleep), `initDb()` + `ensureDemoMatch()` reload `last_seq`, `cycle_number`, `status`, `phase_until`, and `sim_state` directly from PostgreSQL.

---

## 5. Prediction Settlement & Leaderboard

- **Locking**: Inside a transaction holding `SELECT ... FOR UPDATE` on `matches`, reject `409 MATCH_PAUSED` when not live, `409 WRONG_INNINGS` if `innings !== match.innings`, `409 OVER_LOCKED` if any ball already exists for `(match_id, cycle_number, innings, over_num)`, and `409 DUPLICATE_PREDICTION` via the DB unique constraint (`23505`).
- **Atomic settlement**: When an over completes (or an innings ends mid-over), `settleOverPredictions()` runs inside the **same DB transaction** as the closing ball: sums `runs_off_bat + extras_runs`, awards **`10` pts** for exact bucket match (`0-5`, `6-10`, `11+`) and **`0` pts** otherwise, and sets `settled = true`. Any pending predictions for unbowled future overs when an innings ends early settle as `status = 'void'`, `points_awarded = 0`.
- **Leaderboard**: Cumulative across all match cycles, ordered by `points DESC, "correctPicks" DESC, name ASC`.

---

## 6. AI Grounding, Fallback & Quota Design

Implemented in [server/ai.js](./server/ai.js) and [server/moderation.js](./server/moderation.js):

- **Model split (surviving Groq's 100 RPD per-model free cap)**:
  - **`openai/gpt-oss-20b` (`GROQ_MODEL`)**: high-value event commentary (wickets, `4`, `6`, batter 50/100, team 50/100/150/200) and G2 3-highlight innings summaries. Capped via `GROQ_COMMENTARY_MAX_PER_MIN` and `GROQ_COMMENTARY_MAX_PER_DAY` (production Render cap: `25/day`).
  - **`openai/gpt-oss-120b` (`GROQ_ASK_MODEL`)**: reserved exclusively for user-facing `POST /api/matches/:id/ask` (`10 req/min/IP`) and optional Layer-2 chat moderation.
- **Reasoning-model fix**: Sends `reasoning_effort: "low"` with generous `max_tokens` (`ask: 800`, `commentary: 300`, `summary: 600`, `moderation: 200`) so reasoning tokens never starve `message.content`.
- **Non-blocking commentary**: Every ball immediately persists and broadcasts a deterministic template line (`commentarySource: "template"`). When Groq upgrades a boundary/wicket/milestone asynchronously, it updates the DB row and emits a separate `"type": "commentary"` event (never duplicating `"type": "ball"`). On `429`, honors `Retry-After` (or 60s cooldown) and logs HTTP status + body without logging the API key.
- **Grounded `/ask`**: Supplies only compact PostgreSQL context (score, overs, target, last 12 balls, top 4 batters/bowlers, prediction counts, top 3 leaderboard). System prompt forbids outside cricket knowledge and requires returning `"The stored match data does not contain that information."` when absent. On LLM failure/missing key, returns an honest factual fallback built from stored match state.
- **2-layer chat moderation**: Layer 1 is a `<1ms` local filter (profanity, slurs, threats, repeated-char/link spam). Layer 2 calls `gpt-oss-120b` with a `1.5s` timeout and **fails open** on timeout/`429`/error so chat never stalls. Blocked messages return `422`, consume no rate quota, and are never stored or broadcast.

---

## 7. Pruning & Retention Policy

Running periodically on new cycle turnover and once daily (non-blocking):
- **`balls`**: deletes rows older than the last 3 completed cycles (`cycle_number < currentCycle - 3`). Keeps active + last 3 completed cycles for replay and scrollback.
- **`chat_messages`**: deletes rows older than 7 days.
- **`predictions` & `innings_summaries`**: **never pruned** (cumulative leaderboard history stays exact; summary rows are tiny).
- **`matches.last_seq`**: permanent monotonic high-water mark — never decreases when old `balls` rows are pruned.

---

## 8. Trade-Offs: Single Instance vs. Redis Multi-Instance Scaling

This project intentionally runs as a **single Node.js process** (no Redis, no Socket.IO, no microservices):
- **Why**: One origin eliminates CORS complexity, keeps deployment on a single free web service, removes extra moving parts that can break, and stays fully explainable in a 20-minute walkthrough. At 50 concurrent WebSocket clients (~30 KB per ball fan-out), in-process broadcast completes in milliseconds.
- **Limit**: Horizontal scaling (2+ Node replicas) does **not** work out of the box because WebSocket rooms, the in-memory chat/ask rate-limit maps, the Groq budget counters, and the simulator timer live in one process's memory.
- **Scaling path with Redis**:
  1. Publish committed balls, chat messages, commentary upgrades, and summaries to **Redis Pub/Sub** channels keyed by `matchId`; every Node replica subscribes and fans out to its local WS sockets.
  2. Guard the simulator timer with a **Redis leader lock** (e.g., expiring lease) or run it as one dedicated worker process so only one instance ticks `demo`.
  3. Move the `5/10s` chat and `10/min` ask rate limiters to **Redis sorted sets / atomic Lua scripts** so limits hold globally across replicas.

---

## 9. Free-Tier Hosting Math & Keep-Alive (Render + Neon + UptimeRobot)

### Render Free Web Service (Singapore, colocated with Neon `ap-southeast-1`)
- **Monthly allowance**: `750` free instance-hours/month (shared across the entire workspace).
- **December (25–31 Dec, 7 days)**: `7 × 24 = 168 hrs` (well under `750`).
- **January (31 days)**: `31 × 24 = 744 hrs ≤ 750 hrs` — **6-hour margin**. Krikbuzz Live MUST remain the **only** free web service in this Render workspace.
- **Idle sleep mitigation**: Render spins down free web services after 15 minutes with no inbound traffic (30–60s cold start breaks idle WebSockets). **UptimeRobot Free** sends `GET /api/health` every **5–10 minutes** to keep the instance warm continuously.
- **Honest residual risk**: Render may still restart free instances occasionally for deploys or maintenance. DB-backed simulator recovery ensures `last_seq` and match state resume without resetting or duplicating.

### Neon Free PostgreSQL (`ap-southeast-1`)
- **Limits**: `100 CU-hours/month`, `1 GB` storage, scale-to-zero after 5 minutes of inactivity.
- **Honest CU-hour risk**: Because the simulator writes every 3 seconds continuously, Neon never hits 5 minutes idle. At the smallest `0.25 CU` compute size:
  - Dec 21–31 (11 days): `~264h × 0.25 CU = ~66 CU-hours` (**fits** inside December's 100 CU-h cap).
  - Jan 1–31 (31 days): `744h × 0.25 CU = 186 CU-hours` (**exceeds** 100 CU-h/month mid-January if unchanged).
- **Mitigation & checkpoint**: Compute is pinned to `0.25 CU` (autoscaling disabled), retention pruning keeps storage well below `1 GB`, and actual Neon dashboard burn is monitored across **25–31 Dec**. If January projection exceeds `100 CU-hours`, migrate `DATABASE_URL` before `31 Dec` to a non-CU-metered free Postgres (e.g., Supabase Free pooler) with the exact same schema and amend Constitution Principle II.
