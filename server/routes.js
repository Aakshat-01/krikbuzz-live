import { Router } from 'express';
import { ensureDemoMatch, formatOvers, getPool } from './db.js';
import { createAuthRouter, requireAdmin, requireAuth } from './auth.js';
import { askMatch } from './ai.js';
import { moderateChatMessage } from './moderation.js';
import { formatBallRow } from './simulator.js';

const VALID_BUCKETS = new Set(['0-5', '6-10', '11+']);
const CHAT_WINDOW_MS = 10_000;
const CHAT_MAX_PER_WINDOW = 5;
const ASK_WINDOW_MS = 60_000;
const ASK_MAX_PER_WINDOW = 10;

export function formatMatchRow(row, inningsSummaries = []) {
  const state = row.sim_state || {};
  const battingPlayers = Array.isArray(state.battingPlayers) ? state.battingPlayers : [];
  const bowlers = Array.isArray(state.bowlers) ? state.bowlers : [];

  return {
    id: row.id,
    cycleNumber: row.cycle_number,
    teamA: row.team_a,
    teamB: row.team_b,
    battingTeam: row.batting_team,
    bowlingTeam: row.bowling_team,
    innings: row.innings,
    status: row.status,
    targetRuns: row.target_runs,
    runs: row.runs,
    wickets: row.wickets,
    legalBalls: row.legal_balls,
    overs: formatOvers(row.legal_balls),
    currentStriker: battingPlayers[state.strikerIdx ?? 0] || null,
    currentNonStriker: battingPlayers[state.nonStrikerIdx ?? 1] || null,
    currentBowler: bowlers[state.bowlerIdx ?? 0] || null,
    lastSeq: row.last_seq,
    resultText: row.result_text,
    batterStats: state.batterStats || {},
    bowlerStats: state.bowlerStats || {},
    inningsSummaries
  };
}

function formatPredictionRow(row) {
  return {
    id: row.id,
    matchId: row.match_id,
    cycleNumber: row.cycle_number,
    innings: row.innings,
    over: row.over_num,
    bucket: row.bucket,
    actualRuns: row.actual_runs,
    pointsAwarded: row.points_awarded,
    settled: row.settled,
    status: row.status,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  };
}

function formatChatRow(row) {
  return {
    id: Number(row.id),
    matchId: row.match_id,
    userId: row.user_id,
    userName: row.user_name,
    text: row.text,
    moderated: row.moderated,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  };
}

function parseSinceQuery(raw) {
  if (raw === undefined || raw === '') return 0;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function createApiRouter({ simulator, getWsHub } = {}) {
  const router = Router();
  const chatRateBuckets = new Map(); // userId -> number[] timestamps
  const askRateBuckets = new Map(); // ip -> number[] timestamps

  function getActiveTimestamps(map, key, windowMs, nowMs) {
    const cutoff = nowMs - windowMs;
    const recent = (map.get(key) || []).filter((ts) => ts > cutoff);
    if (recent.length > 0) map.set(key, recent);
    else map.delete(key);
    return recent;
  }

  function getActiveChatTimestamps(userId, nowMs) {
    return getActiveTimestamps(chatRateBuckets, userId, CHAT_WINDOW_MS, nowMs);
  }

  router.get('/health', (_req, res) => {
    return res.status(200).json({ status: 'ok' });
  });

  router.use('/auth', createAuthRouter());

  router.get('/matches', async (_req, res, next) => {
    try {
      await ensureDemoMatch();
      const db = getPool();
      const matchesRes = await db.query('SELECT * FROM matches ORDER BY id ASC');
      const summariesRes = await db.query(
        'SELECT match_id, cycle_number, innings, highlights, source, created_at FROM innings_summaries ORDER BY innings ASC'
      );

      const summariesByMatchCycle = new Map();
      for (const s of summariesRes.rows) {
        const key = `${s.match_id}:${s.cycle_number}`;
        if (!summariesByMatchCycle.has(key)) summariesByMatchCycle.set(key, []);
        summariesByMatchCycle.get(key).push({
          innings: s.innings,
          highlights: s.highlights,
          source: s.source,
          createdAt: s.created_at
        });
      }

      const matches = matchesRes.rows.map((row) =>
        formatMatchRow(row, summariesByMatchCycle.get(`${row.id}:${row.cycle_number}`) || [])
      );

      return res.status(200).json({ matches });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/matches/:id/balls', async (req, res, next) => {
    try {
      const since = parseSinceQuery(req.query.since);
      if (since === null) {
        return res.status(400).json({ error: 'Query parameter "since" must be a non-negative integer.' });
      }

      const db = getPool();
      const matchRes = await db.query(
        'SELECT id, target_runs FROM matches WHERE id = $1',
        [req.params.id]
      );
      if (matchRes.rows.length === 0) {
        return res.status(404).json({ error: 'Match not found.' });
      }

      const targetRuns = matchRes.rows[0].target_runs;
      const ballsRes = await db.query(
        `SELECT * FROM balls
         WHERE match_id = $1 AND seq > $2
         ORDER BY seq ASC`,
        [req.params.id, since]
      );

      return res.status(200).json({
        balls: ballsRes.rows.map((row) => formatBallRow(row, targetRuns))
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/matches/:id/predictions', requireAuth, async (req, res, next) => {
    const innings = req.body?.innings;
    const over = req.body?.over;
    const bucket = req.body?.bucket;

    if (!Number.isInteger(innings) || (innings !== 1 && innings !== 2)) {
      return res.status(400).json({ error: 'Field "innings" must be integer 1 or 2.' });
    }
    if (!Number.isInteger(over) || over < 1 || over > 20) {
      return res.status(400).json({ error: 'Field "over" must be an integer between 1 and 20.' });
    }
    if (typeof bucket !== 'string' || !VALID_BUCKETS.has(bucket)) {
      return res.status(400).json({ error: 'Field "bucket" must be one of "0-5", "6-10", or "11+".' });
    }

    const db = getPool();
    const client = await db.connect();
    try {
      await client.query('BEGIN');

      const matchRes = await client.query(
        'SELECT id, cycle_number, innings, status FROM matches WHERE id = $1 FOR UPDATE',
        [req.params.id]
      );
      if (matchRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Match not found.' });
      }

      const match = matchRes.rows[0];
      if (match.status !== 'live') {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'Predictions are closed while the match is paused between innings or cycles.',
          code: 'MATCH_PAUSED'
        });
      }

      if (innings !== match.innings) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'Predictions are only open for the current innings.',
          code: 'WRONG_INNINGS'
        });
      }

      // Lock atomically once any ball has been persisted for this over.
      const startedRes = await client.query(
        `SELECT 1 FROM balls
         WHERE match_id = $1 AND cycle_number = $2 AND innings = $3 AND over_num = $4
         LIMIT 1`,
        [match.id, match.cycle_number, innings, over]
      );
      if (startedRes.rows.length > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'Predictions are locked because this over has already started.',
          code: 'OVER_LOCKED'
        });
      }

      const inserted = await client.query(
        `INSERT INTO predictions (match_id, cycle_number, user_id, innings, over_num, bucket, points_awarded, settled, status)
         VALUES ($1, $2, $3, $4, $5, $6, 0, FALSE, 'pending')
         RETURNING *`,
        [match.id, match.cycle_number, req.user.id, innings, over, bucket]
      );

      await client.query('COMMIT');
      return res.status(201).json({ prediction: formatPredictionRow(inserted.rows[0]) });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (err?.code === '23505') {
        return res.status(409).json({
          error: 'Prediction already submitted for this over.',
          code: 'DUPLICATE_PREDICTION'
        });
      }
      return next(err);
    } finally {
      client.release();
    }
  });

  router.get('/matches/:id/predictions/me', requireAuth, async (req, res, next) => {
    try {
      const db = getPool();
      const matchRes = await db.query('SELECT id FROM matches WHERE id = $1', [req.params.id]);
      if (matchRes.rows.length === 0) {
        return res.status(404).json({ error: 'Match not found.' });
      }

      const predsRes = await db.query(
        `SELECT * FROM predictions
         WHERE match_id = $1 AND user_id = $2
         ORDER BY created_at DESC
         LIMIT 50`,
        [req.params.id, req.user.id]
      );

      return res.status(200).json({ predictions: predsRes.rows.map(formatPredictionRow) });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/matches/:id/leaderboard', async (req, res, next) => {
    try {
      const db = getPool();
      const matchRes = await db.query('SELECT id FROM matches WHERE id = $1', [req.params.id]);
      if (matchRes.rows.length === 0) {
        return res.status(404).json({ error: 'Match not found.' });
      }

      const lbRes = await db.query(
        `SELECT
           u.id AS "userId",
           u.name,
           COALESCE(SUM(p.points_awarded), 0)::int AS points,
           COUNT(*) FILTER (WHERE p.status = 'won')::int AS "correctPicks",
           COUNT(*) FILTER (WHERE p.status IN ('won', 'lost'))::int AS "settledPicks"
         FROM users u
         JOIN predictions p ON p.user_id = u.id
         WHERE p.match_id = $1
         GROUP BY u.id, u.name
         ORDER BY points DESC, "correctPicks" DESC, u.name ASC`,
        [req.params.id]
      );

      return res.status(200).json({ leaderboard: lbRes.rows });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/matches/:id/chat', async (req, res, next) => {
    try {
      const db = getPool();
      const matchRes = await db.query('SELECT id FROM matches WHERE id = $1', [req.params.id]);
      if (matchRes.rows.length === 0) {
        return res.status(404).json({ error: 'Match not found.' });
      }

      const chatRes = await db.query(
        `SELECT * FROM (
           SELECT * FROM chat_messages
           WHERE match_id = $1
           ORDER BY created_at DESC, id DESC
           LIMIT 50
         ) recent
         ORDER BY created_at ASC, id ASC`,
        [req.params.id]
      );

      return res.status(200).json({ messages: chatRes.rows.map(formatChatRow) });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/matches/:id/chat', requireAuth, async (req, res, next) => {
    try {
      const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (!text || text.length > 500) {
        return res.status(400).json({ error: 'Chat message must be 1 to 500 characters.' });
      }

      const db = getPool();
      const matchRes = await db.query('SELECT id FROM matches WHERE id = $1', [req.params.id]);
      if (matchRes.rows.length === 0) {
        return res.status(404).json({ error: 'Match not found.' });
      }

      const nowMs = Date.now();
      const recent = getActiveChatTimestamps(req.user.id, nowMs);
      if (recent.length >= CHAT_MAX_PER_WINDOW) {
        const retryAfterMs = Math.max(200, CHAT_WINDOW_MS - (nowMs - recent[0]));
        return res.status(429).json({
          error: `Rate limit exceeded: max ${CHAT_MAX_PER_WINDOW} messages per 10 seconds.`,
          code: 'RATE_LIMITED',
          retryAfterMs
        });
      }

      // Blocked messages never consume rate quota, are never persisted, and never broadcast.
      const mod = await moderateChatMessage(text);
      if (!mod.allowed) {
        return res.status(422).json({
          error: `Message blocked by moderation: ${mod.reason}`,
          code: 'MODERATION_BLOCKED'
        });
      }

      // Record accepted timestamp only after validation & moderation pass.
      const updatedRecent = getActiveChatTimestamps(req.user.id, Date.now());
      updatedRecent.push(Date.now());
      chatRateBuckets.set(req.user.id, updatedRecent);

      const inserted = await db.query(
        `INSERT INTO chat_messages (match_id, user_id, user_name, text, moderated, moderation_note)
         VALUES ($1, $2, $3, $4, TRUE, $5)
         RETURNING *`,
        [req.params.id, req.user.id, req.user.name, text, mod.note]
      );

      const message = formatChatRow(inserted.rows[0]);
      const wsHub = getWsHub ? getWsHub() : null;
      if (wsHub) {
        wsHub.broadcast(req.params.id, { type: 'chat', ...message });
      }

      return res.status(201).json({ message });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/matches/:id/ask', async (req, res, next) => {
    try {
      const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
      if (!question || question.length > 300) {
        return res.status(400).json({ error: 'Question must be 1 to 300 characters.' });
      }

      const ip = req.ip || req.socket?.remoteAddress || 'unknown';
      const nowMs = Date.now();
      const recent = getActiveTimestamps(askRateBuckets, ip, ASK_WINDOW_MS, nowMs);
      if (recent.length >= ASK_MAX_PER_WINDOW) {
        return res.status(429).json({
          error: `Rate limit exceeded: max ${ASK_MAX_PER_WINDOW} questions per minute.`,
          code: 'ASK_RATE_LIMITED'
        });
      }

      const result = await askMatch(req.params.id, question);
      const updated = getActiveTimestamps(askRateBuckets, ip, ASK_WINDOW_MS, Date.now());
      updated.push(Date.now());
      askRateBuckets.set(ip, updated);

      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  });

  router.post('/matches/:id/simulate', requireAuth, requireAdmin, async (req, res, next) => {
    try {
      if (!simulator || req.params.id !== 'demo') {
        const db = getPool();
        const exists = await db.query('SELECT id FROM matches WHERE id = $1', [req.params.id]);
        if (exists.rows.length === 0) {
          return res.status(404).json({ error: 'Match not found.' });
        }
        return res.status(400).json({ error: 'Simulation is only active for match "demo".' });
      }

      const ball = await simulator.step({ forceAdvance: true });
      return res.status(200).json({ ball });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

export function errorHandler(err, _req, res, _next) {
  const status = Number.isInteger(err?.status) ? err.status : 500;
  if (status >= 500) {
    console.error('[server] Request error:', err);
  }
  return res.status(status).json({
    error: status >= 500 ? 'Internal server error.' : err.message || 'Request failed.'
  });
}
