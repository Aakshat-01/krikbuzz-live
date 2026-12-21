import { Router } from 'express';
import { ensureDemoMatch, formatOvers, getPool } from './db.js';
import { createAuthRouter } from './auth.js';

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

export function createApiRouter() {
  const router = Router();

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
