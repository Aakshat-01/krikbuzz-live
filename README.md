# Krikbuzz Live

A mobile-first, real-time cricket match centre with AI commentary, grounded match Q&A, over-run predictions, cumulative leaderboard, and moderated fan chat — built solo for **India AI Open Round 2** (Full Stack Developer, Build level).

- **Live Link**: https://krikbuzz-live-oj5x.onrender.com
- **Stack**: Single-origin Node.js service (Express + native `ws` + Vite-built React static UI) + PostgreSQL (Neon free tier) + Groq API
- **Always-Live Match**: Built-in T20 simulator drives match id `"demo"` continuously (`Mumbai Meteors` vs `Delhi Dynamos`), 1 ball every 3 seconds, looping indefinitely with monotonically increasing `seq`.

> Note: Hosted on Render Free + Neon Free (Singapore region). An external UptimeRobot HTTP monitor pings `GET /api/health` every 5–10 minutes to prevent Render's 15-minute idle sleep. See [ARCHITECTURE.md](./ARCHITECTURE.md) for the exact free-tier hours math and trade-offs.

---

## Local Setup

### Prerequisites
- Node.js `>= 20` (developed on `v26.15.0`)
- npm `>= 10` (developed on `11.7.0`)
- A PostgreSQL connection string (Neon free tier recommended; no local Docker/PostgreSQL required)
- Optional: a [Groq API key](https://console.groq.com) for live AI commentary, grounded `/ask`, and Layer-2 chat moderation (the app degrades gracefully to deterministic templates when blank)

### Steps

```bash
git clone https://github.com/Aakshat-01/krikbuzz-live.git
cd krikbuzz-live
npm install
cp .env.example .env   # then fill in DATABASE_URL, JWT_SECRET, etc.
npm run build          # builds React client into dist/
npm start              # starts single-origin Express + WebSocket + simulator on PORT (default 3000)
```

For local frontend hot-reload during development, run `npm run dev:server` and `npm run dev` in two terminals (Vite proxies `/api` and `/ws` to `http://localhost:3000`).

---

## Environment Variables (`.env.example`)

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | No | `development` | `development` or `production` (strictly requires `ADMIN_*` in production) |
| `PORT` | No | `3000` | HTTP + WebSocket listen port |
| `DATABASE_URL` | **Yes** | — | PostgreSQL connection string (Neon `sslmode=verify-full` recommended) |
| `JWT_SECRET` | **Yes** | — | Signing secret for 24h Bearer JWT tokens |
| `ADMIN_EMAIL` | Prod only | admin@krikbuzz.live | Email for idempotently seeded demo-only admin account (warns & skips in dev if blank) |
| `ADMIN_PASSWORD` | Prod only | Admin@krikbuzz | Password for demo-only admin account (hashed with bcrypt cost 10 on seed) |
| `ADMIN_NAME` | No | Krikbuzz Admin | Display name for seeded admin account |
| `GROQ_API_KEY` | No | blank | Groq API key; blank enables deterministic template & offline fallback mode |
| `GROQ_MODEL` | No | `openai/gpt-oss-20b` | Model for async event-priority commentary & G2 innings summaries |
| `GROQ_ASK_MODEL` | No | `openai/gpt-oss-120b` | Model for grounded `POST /api/matches/:id/ask` & Layer-2 chat moderation |
| `GROQ_COMMENTARY_MAX_PER_MIN` | No | `4` | Per-minute cap on background commentary LLM calls |
| `GROQ_COMMENTARY_MAX_PER_DAY` | No | `60` | Daily cap on background commentary LLM calls (set to `25` on Render prod to preserve headroom inside 100 RPD) |
| `SIM_INTERVAL_MS` | No | `3000` | Simulator cadence in milliseconds (`3000` = 1 delivery every 3s) |

---

## Test Logins (Demo Accounts Only)

| Role | Email | Password | Notes |
| --- | --- | --- | --- |
| **Fan** | Create any account via UI **Sign in → Sign up** or `POST /api/auth/signup` | *(user-chosen, ≥6 chars)* | Grants access to over predictions & fan chat |
| **Admin** | admin@krikbuzz.live | Admin@krikbuzz | Seeded from `ADMIN_EMAIL` / `ADMIN_PASSWORD` env vars. Demo-only account; admin privilege is limited strictly to `POST /api/matches/:id/simulate`. |

> Security note: No real passwords, tokens, or API keys are committed to this repository. Replace the placeholders above only if you choose to publish a dedicated throwaway demo account for graders.

---

## Feature Status Table

| Item | Requirement | Status | Notes |
| --- | --- | --- | --- |
| **M1** | Auth & Roles (signup, login, bcrypt, JWT Bearer, fan/admin, `401`/`403`, env admin seed, admin `/simulate`) | **Working** | Tested in `tests/contract.test.js` |
| **M2** | Live Feed & Data Model (monotonic `seq`, legal-ball overs, wides/no-balls, full ball snapshot, `/matches`, `/balls?since=`) | **Working** | Tested incl. opening-ball wide & no-ball accounting |
| **M3** | Realtime (`/ws?matchId=&since=`, `<1s` fan-out, gap/dup-free replay, 25s ping/pong, UI status & auto-reconnect) | **Working** | Verified with 50 simultaneous clients on live Render URL (`p95 987ms`, 15-client reconnect replay: 0 gaps / 0 dupes) |
| **M4** | Predictions & Leaderboard (`0-5`/`6-10`/`11+`, lock on start, DB unique constraint, 10/0 settlement, void unbowled, cumulative ranks) | **Working** | `UNIQUE (user_id, match_id, cycle_number, innings, over_num)` |
| **M5** | Fan Chat (WS `type: "chat"`, sliding 5/10s rate limit `429`, Layer-1 local + Layer-2 `1.5s` fail-open moderation `422`) | **Working** | Blocked messages never persisted, broadcast, or counted against quota |
| **M6** | AI Commentary (async, non-blocking, template fallback) & Grounded `/ask` (Groq, refusal on missing data) | **Working** | Split models: `gpt-oss-20b` commentary/summary, `gpt-oss-120b` ask/moderation; live `/ask` grounding & refusal verified |
| **M7** | Product Quality (responsive mobile-first `360px` + desktop broadcast desk, collapsible overs, loading/empty/error states, a11y basics) | **Working** | `aria-live="polite"` score, labels, focus rings, `prefers-reduced-motion` |
| **G2** | AI Innings Summary (3 grounded highlights on innings end + template fallback) | **Working** | Stored in `innings_summaries` and broadcast via WS `type: "summary"` |
| **G1** | Redis multi-instance scaling | **Out of Scope** | Single-instance by design; scaling path documented in [ARCHITECTURE.md](./ARCHITECTURE.md) |
| **Bonus** | Wicket push notifications, offline PWA scorecard, voice "Ask the match" | **Not Built** | Deferred behind mandatory + live deployment scope |

---

## API & WebSocket Contract

| Method / Path | Auth | Behavior |
| --- | --- | --- |
| `GET /api/health` | Public | `200 { "status": "ok" }` |
| `POST /api/auth/signup` | Public | `{ email, password, name }` → `201 { token, user }` (always role `"fan"`, `409` duplicate) |
| `POST /api/auth/login` | Public | `{ email, password }` → `200 { token, user }` (`401` invalid) |
| `GET /api/matches` | Public | `200 { matches: [...] }` incl. always-live `"demo"` match |
| `GET /api/matches/:id/balls?since=<seq>` | Public | `200 { balls: [...] }` ordered ascending (`seq > since`; retains active + last 3 completed cycles) |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Replays missed balls in order, then streams live `{ "type": "ball", "seq": ... }`, `"chat"`, `"commentary"`, `"summary"`, `"status"` |
| `POST /api/matches/:id/predictions` | Bearer JWT | `{ innings, over, bucket }` (`"0-5"` \| `"6-10"` \| `"11+"`) → `201` (`409` duplicate/locked/wrong-innings/paused) |
| `GET /api/matches/:id/leaderboard` | Public | `200 { leaderboard: [...] }` cumulative (`points DESC, correctPicks DESC, name ASC`) |
| `POST /api/matches/:id/chat` | Bearer JWT | `{ text }` → `201` (`429` >5/10s, `422` moderation block — never broadcast) |
| `POST /api/matches/:id/ask` | Public (10 req/min/IP) | `{ question }` → `200 { answer }` grounded strictly in stored match data |
| `POST /api/matches/:id/simulate` | Bearer JWT (`admin`) | `200 { ball }` (`401` unauth, `403` fan) |

---

## Testing & Verification

### Commands

```bash
npm run build                                                       # Build React UI into dist/
npm test                                                            # Contract, auth, simulator, pruning, predictions, chat, AI tests
node tests/ws-load-test.js http://localhost:3000                    # 50-client WS load + 15-client reconnect replay (local)
node tests/ws-load-test.js https://krikbuzz-live-oj5x.onrender.com  # Same 50-client test against live deployment
```

> Note: Running `npm test` locally against the same Neon `DATABASE_URL` used by the live Render deployment can cause `demo`-match sequence assertions to race with Render's active 3-second simulator. Point local `.env` to a separate Neon `dev` branch for isolated deterministic runs.

### Verified Live Load Test Result

- **50 simultaneous WebSocket clients** on `https://krikbuzz-live-oj5x.onrender.com`: **PASSED**
  - Fan-out latency: **p95 = `987ms`** (under the `1000ms` threshold)
  - **15-client disconnect & reconnect replay**: **0 gaps, 0 duplicates**
- **Live `/ask` grounding check (`openai/gpt-oss-120b`)**:
  - `"What is the current score?"` → real grounded answer (e.g., `"The current score is 61/2."`)
  - `"Who won the 2011 Cricket World Cup?"` → `"The stored match data does not contain that information."`

---

## AI Usage Log

### Development-Time AI
- I used **Antigravity** during development to help with planning,
implementation, UI improvements, and reviewing parts of the code and
tests. I reviewed the changes and handled the project decisions,
testing, deployment configuration, Git operations, and final submission.

### Runtime AI (Groq API)
- **Model split for free-tier survival (100 RPD per-model free cap)**:
  - `openai/gpt-oss-20b` (`GROQ_MODEL`): async event-priority commentary (wickets, fours, sixes, milestones) and G2 3-highlight innings summaries. Capped via `GROQ_COMMENTARY_MAX_PER_DAY` (configured to **`25/day`** in Render production; `.env.example` default `60/day`).
  - `openai/gpt-oss-120b` (`GROQ_ASK_MODEL`): strictly reserved for user-initiated `POST /api/matches/:id/ask` (up to `10 req/min/IP`) and optional Layer-2 chat moderation (`1.5s` timeout, fail-open).
- **Reasoning-model configuration**: Passes `reasoning_effort: "low"` with raised token budgets (`ask: 800`, `commentary: 300`, `innings summary: 600`, `moderation: 200`) so reasoning tokens never starve `message.content`.
- **Degradation & logging**: Every ball ships immediately with deterministic template commentary; any Groq `429`, timeout, or error is logged with HTTP status/message (never the API key) and falls back cleanly without stalling the live feed or chat.

---

## Documentation

- [ARCHITECTURE.md](./ARCHITECTURE.md) — system diagram, data model, plain-words WebSocket replay algorithm, simulator design, prediction settlement, AI fallback/quota design, pruning, scaling path, and Render/Neon free-tier math.
