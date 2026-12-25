import { TEAM_A, TEAM_B, ensureDemoMatch, formatOvers, getPool } from './db.js';
import { config } from './config.js';

const INNINGS_BREAK_MS = 10_000;
const POST_MATCH_PAUSE_MS = 15_000;
const MAX_LEGAL_BALLS = 120;
const MAX_WICKETS = 10;
const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

const WICKET_TYPES = ['caught', 'bowled', 'lbw', 'run out'];

// Realistic T20 outcome weights summing to 100 (~8.0-8.8 RPO).
function rollDeliveryOutcome(rng = Math.random) {
  const r = rng() * 100;
  if (r < 30) return { runsOffBat: 0, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false };
  if (r < 61) return { runsOffBat: 1, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false };
  if (r < 71) return { runsOffBat: 2, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false };
  if (r < 73) return { runsOffBat: 3, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false };
  if (r < 84) return { runsOffBat: 4, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false };
  if (r < 90) return { runsOffBat: 6, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false };
  if (r < 95) {
    const wicketType = WICKET_TYPES[Math.floor(rng() * WICKET_TYPES.length)];
    return { runsOffBat: 0, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: true, wicketType };
  }
  if (r < 98) return { runsOffBat: 0, extrasType: 'wide', extrasRuns: 1, isLegal: false, isWicket: false };
  const nbBatChoices = [0, 0, 1, 4];
  const runsOffBat = nbBatChoices[Math.floor(rng() * nbBatChoices.length)];
  return { runsOffBat, extrasType: 'no-ball', extrasRuns: 1, isLegal: false, isWicket: false };
}

export function buildTemplateCommentary({ batsman, bowler, runsOffBat, extrasType, isWicket, wicketType }) {
  if (extrasType === 'wide') {
    return `${bowler} drifts one down leg — Wide called, 1 extra run added.`;
  }
  if (extrasType === 'no-ball') {
    if (runsOffBat === 4) {
      return `No-ball by ${bowler} and ${batsman} crunches it away for FOUR! Free hit runs.`;
    }
    if (runsOffBat > 0) {
      return `No-ball from ${bowler}, ${batsman} works ${runsOffBat} run${runsOffBat > 1 ? 's' : ''} off the bat.`;
    }
    return `Overstepped! No-ball from ${bowler}, 1 extra run added.`;
  }
  if (isWicket) {
    if (wicketType === 'bowled') return `TIMBER! ${bowler} cleans up ${batsman}!`;
    if (wicketType === 'lbw') return `Big appeal and given! ${batsman} is LBW to ${bowler}.`;
    if (wicketType === 'run out') return `Direct hit! ${batsman} is caught short — run out.`;
    return `In the air and taken! ${batsman} departs off ${bowler}.`;
  }
  if (runsOffBat === 6) return `SIX! ${batsman} launches ${bowler} cleanly over the ropes.`;
  if (runsOffBat === 4) return `FOUR! ${batsman} pierces the gap off ${bowler}.`;
  if (runsOffBat === 0) return `Dot ball. ${bowler} keeps it tight to ${batsman}.`;
  return `${batsman} nudges ${bowler} for ${runsOffBat} run${runsOffBat > 1 ? 's' : ''}.`;
}

export function formatBallRow(row, targetRuns = null) {
  return {
    seq: row.seq,
    matchId: row.match_id,
    cycleNumber: row.cycle_number,
    innings: row.innings,
    over: row.over_num,
    ball: row.ball_num,
    batsman: row.batsman,
    bowler: row.bowler,
    runsOffBat: row.runs_off_bat,
    extrasType: row.extras_type,
    extrasRuns: row.extras_runs,
    isLegal: row.is_legal,
    isWicket: row.is_wicket,
    wicket: row.is_wicket
      ? { type: row.wicket_type, player: row.dismissed_player }
      : null,
    scoreSnapshot: {
      runs: row.score_runs,
      wickets: row.score_wickets,
      overs: row.score_overs,
      targetRuns: row.innings === 2 ? targetRuns : null
    },
    commentary: row.commentary,
    commentarySource: row.commentary_source,
    timestamp: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  };
}

function getTeamRoster(name) {
  return name === TEAM_A.name ? TEAM_A : TEAM_B;
}

function freshSimState(battingTeam, bowlingTeam, firstInnings = null) {
  return {
    battingPlayers: battingTeam.players,
    bowlingPlayers: bowlingTeam.players,
    bowlers: bowlingTeam.bowlers,
    strikerIdx: 0,
    nonStrikerIdx: 1,
    nextBatterIdx: 2,
    bowlerIdx: 0,
    batterStats: {},
    bowlerStats: {},
    firstInnings
  };
}

function ensureStatEntry(map, name, defaults) {
  if (!map[name]) {
    map[name] = { ...defaults };
  }
  return map[name];
}

function pickNextBowlerIdx(currentIdx, totalBowlers) {
  return (currentIdx + 1) % totalBowlers;
}

function computeResultText(match, secondInningsRuns, secondInningsWickets) {
  const firstRuns = match.sim_state?.firstInnings?.runs ?? Math.max(0, (match.target_runs || 1) - 1);
  if (secondInningsRuns > firstRuns) {
    const wicketsLeft = Math.max(0, MAX_WICKETS - secondInningsWickets);
    return `${match.batting_team} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}`;
  }
  if (secondInningsRuns === firstRuns) {
    return 'Match tied';
  }
  const margin = firstRuns - secondInningsRuns;
  return `${match.bowling_team} won by ${margin} run${margin === 1 ? '' : 's'}`;
}

export function getRunsBucket(totalRuns) {
  if (totalRuns <= 5) return '0-5';
  if (totalRuns <= 10) return '6-10';
  return '11+';
}

export async function settleOverPredictions(
  client,
  { matchId, cycleNumber, innings, overNum, inningsEnded = false }
) {
  const runsRes = await client.query(
    `SELECT COALESCE(SUM(runs_off_bat + extras_runs), 0)::int AS total
     FROM balls
     WHERE match_id = $1 AND cycle_number = $2 AND innings = $3 AND over_num = $4`,
    [matchId, cycleNumber, innings, overNum]
  );
  const actualRuns = runsRes.rows[0]?.total ?? 0;
  const winningBucket = getRunsBucket(actualRuns);

  await client.query(
    `UPDATE predictions
     SET actual_runs = $5,
         points_awarded = CASE WHEN bucket = $6 THEN 10 ELSE 0 END,
         settled = TRUE,
         status = CASE WHEN bucket = $6 THEN 'won' ELSE 'lost' END
     WHERE match_id = $1
       AND cycle_number = $2
       AND innings = $3
       AND over_num = $4
       AND settled = FALSE`,
    [matchId, cycleNumber, innings, overNum, actualRuns, winningBucket]
  );

  // Void any pending predictions for future unbowled overs when an innings ends early.
  if (inningsEnded) {
    await client.query(
      `UPDATE predictions
       SET actual_runs = NULL,
           points_awarded = 0,
           settled = TRUE,
           status = 'void'
       WHERE match_id = $1
         AND cycle_number = $2
         AND innings = $3
         AND over_num > $4
         AND settled = FALSE`,
      [matchId, cycleNumber, innings, overNum]
    );
  }

  return { actualRuns, winningBucket };
}

export async function pruneOldData(matchId, currentCycle, db = getPool()) {
  const result = { deletedBalls: 0, deletedChat: 0 };

  // Keep active cycle + last 3 completed cycles. Never prune predictions or innings_summaries.
  if (currentCycle > 4) {
    const cutoffCycle = currentCycle - 3;
    const ballRes = await db.query(
      'DELETE FROM balls WHERE match_id = $1 AND cycle_number < $2',
      [matchId, cutoffCycle]
    );
    result.deletedBalls = ballRes.rowCount || 0;
  }

  const chatRes = await db.query(
    "DELETE FROM chat_messages WHERE created_at < NOW() - INTERVAL '7 days'"
  );
  result.deletedChat = chatRes.rowCount || 0;

  return result;
}

export function createSimulator({
  matchId = 'demo',
  intervalMs = config.simIntervalMs,
  onBall = null,
  onStatus = null,
  onOverSettled = null,
  onInningsComplete = null,
  rng = Math.random
} = {}) {
  let mutex = Promise.resolve();
  let timer = null;
  let stopped = false;
  let lastPruneAt = 0;

  function withLock(fn) {
    const run = mutex.then(fn, fn);
    mutex = run.catch(() => {});
    return run;
  }

  async function transitionToInnings2(client, match) {
    const nextBatting = getTeamRoster(match.bowling_team);
    const nextBowling = getTeamRoster(match.batting_team);
    const firstInnings = match.sim_state?.firstInnings || {
      team: match.batting_team,
      runs: match.runs,
      wickets: match.wickets,
      overs: formatOvers(match.legal_balls)
    };
    const simState = freshSimState(nextBatting, nextBowling, firstInnings);
    const targetRuns = firstInnings.runs + 1;

    const updated = await client.query(
      `UPDATE matches
       SET batting_team = $2, bowling_team = $3, innings = 2, status = 'live',
           target_runs = $4, runs = 0, wickets = 0, legal_balls = 0,
           result_text = NULL, phase_until = NULL, sim_state = $5::jsonb, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [match.id, nextBatting.name, nextBowling.name, targetRuns, JSON.stringify(simState)]
    );

    return {
      match: updated.rows[0],
      statusEvent: {
        type: 'status',
        matchId: match.id,
        status: 'live',
        innings: 2,
        targetRuns,
        resultText: null,
        cycleNumber: match.cycle_number
      }
    };
  }

  async function transitionToNewCycle(client, match) {
    const nextCycle = match.cycle_number + 1;
    const swapTeams = nextCycle % 2 === 0;
    const firstBatting = swapTeams ? TEAM_B : TEAM_A;
    const firstBowling = swapTeams ? TEAM_A : TEAM_B;
    const simState = freshSimState(firstBatting, firstBowling, null);

    // last_seq is intentionally untouched — it NEVER resets across cycles.
    const updated = await client.query(
      `UPDATE matches
       SET cycle_number = $2, batting_team = $3, bowling_team = $4, innings = 1,
           status = 'live', target_runs = NULL, runs = 0, wickets = 0, legal_balls = 0,
           result_text = NULL, phase_until = NULL, sim_state = $5::jsonb, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [match.id, nextCycle, firstBatting.name, firstBowling.name, JSON.stringify(simState)]
    );

    return {
      match: updated.rows[0],
      prunedCycle: nextCycle,
      statusEvent: {
        type: 'status',
        matchId: match.id,
        status: 'live',
        innings: 1,
        targetRuns: null,
        resultText: null,
        cycleNumber: nextCycle
      }
    };
  }

  async function step({ forceAdvance = false, outcomeOverride = null } = {}) {
    return withLock(async () => {
      const db = getPool();
      const client = await db.connect();
      let committedBall = null;
      let statusEvents = [];
      let shouldPruneCycle = null;
      let inningsCompletePayload = null;
      let overCompleted = false;

      try {
        await client.query('BEGIN');

        if (matchId === 'demo') {
          await ensureDemoMatch(client);
        }

        const lockRes = await client.query(
          'SELECT * FROM matches WHERE id = $1 FOR UPDATE',
          [matchId]
        );
        if (lockRes.rows.length === 0) {
          throw Object.assign(new Error(`Match '${matchId}' not found.`), { status: 404 });
        }

        let match = lockRes.rows[0];
        const nowMs = Date.now();

        if (match.status === 'innings_break') {
          const untilMs = match.phase_until ? new Date(match.phase_until).getTime() : 0;
          if (!forceAdvance && untilMs > nowMs) {
            await client.query('COMMIT');
            return null;
          }
          const moved = await transitionToInnings2(client, match);
          match = moved.match;
          statusEvents.push(moved.statusEvent);
        } else if (match.status === 'completed') {
          const untilMs = match.phase_until ? new Date(match.phase_until).getTime() : 0;
          if (!forceAdvance && untilMs > nowMs) {
            await client.query('COMMIT');
            return null;
          }
          const moved = await transitionToNewCycle(client, match);
          match = moved.match;
          shouldPruneCycle = moved.prunedCycle;
          statusEvents.push(moved.statusEvent);
        }

        const state = structuredClone(match.sim_state || {});
        const battingPlayers = state.battingPlayers || TEAM_A.players;
        const bowlers = state.bowlers || TEAM_B.bowlers;
        const batterStats = state.batterStats || {};
        const bowlerStats = state.bowlerStats || {};

        const strikerName = battingPlayers[state.strikerIdx] || battingPlayers[0];
        const bowlerName = bowlers[state.bowlerIdx] || bowlers[0];

        const outcome = outcomeOverride || rollDeliveryOutcome(rng);
        const totalRunsAdded = outcome.runsOffBat + outcome.extrasRuns;

        const nextSeq = match.last_seq + 1;
        const nextRuns = match.runs + totalRunsAdded;
        const nextWickets = match.wickets + (outcome.isWicket ? 1 : 0);
        const nextLegalBalls = match.legal_balls + (outcome.isLegal ? 1 : 0);

        const overNum = Math.min(20, Math.floor(match.legal_balls / 6) + 1);
        // Clamp ball_num >= 1 so opening-ball wides/no-balls satisfy CHECK (ball_num BETWEEN 1 AND 6).
        const ballNum = outcome.isLegal
          ? ((nextLegalBalls - 1) % 6) + 1
          : Math.max(1, match.legal_balls % 6);
        const scoreOvers = formatOvers(nextLegalBalls);

        const bStat = ensureStatEntry(batterStats, strikerName, { runs: 0, balls: 0, fours: 0, sixes: 0, out: false });
        if (outcome.extrasType !== 'wide') bStat.balls += 1;
        bStat.runs += outcome.runsOffBat;
        if (outcome.runsOffBat === 4) bStat.fours += 1;
        if (outcome.runsOffBat === 6) bStat.sixes += 1;
        if (outcome.isWicket) bStat.out = true;

        const bwStat = ensureStatEntry(bowlerStats, bowlerName, { runs: 0, wickets: 0, legalBalls: 0 });
        bwStat.runs += totalRunsAdded;
        if (outcome.isLegal) bwStat.legalBalls += 1;
        if (outcome.isWicket && outcome.wicketType !== 'run out') bwStat.wickets += 1;

        const commentary = buildTemplateCommentary({
          batsman: strikerName,
          bowler: bowlerName,
          runsOffBat: outcome.runsOffBat,
          extrasType: outcome.extrasType,
          isWicket: outcome.isWicket,
          wicketType: outcome.wicketType
        });

        const insertRes = await client.query(
          `INSERT INTO balls (
            match_id, cycle_number, seq, innings, over_num, ball_num,
            batsman, bowler, runs_off_bat, extras_type, extras_runs,
            is_legal, is_wicket, wicket_type, dismissed_player,
            score_runs, score_wickets, score_overs, commentary, commentary_source
          )
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,'template')
          RETURNING *`,
          [
            match.id,
            match.cycle_number,
            nextSeq,
            match.innings,
            overNum,
            ballNum,
            strikerName,
            bowlerName,
            outcome.runsOffBat,
            outcome.extrasType,
            outcome.extrasRuns,
            outcome.isLegal,
            outcome.isWicket,
            outcome.isWicket ? outcome.wicketType : null,
            outcome.isWicket ? strikerName : null,
            nextRuns,
            nextWickets,
            scoreOvers,
            commentary
          ]
        );

        // Rotate batters on odd bat runs or bring next batter on wicket.
        if (outcome.isWicket) {
          if (state.nextBatterIdx < battingPlayers.length) {
            state.strikerIdx = state.nextBatterIdx;
            state.nextBatterIdx += 1;
          }
        } else if (outcome.runsOffBat % 2 === 1) {
          const tmp = state.strikerIdx;
          state.strikerIdx = state.nonStrikerIdx;
          state.nonStrikerIdx = tmp;
        }

        const isOverComplete = outcome.isLegal && nextLegalBalls % 6 === 0;
        if (isOverComplete) {
          overCompleted = true;
          const tmp = state.strikerIdx;
          state.strikerIdx = state.nonStrikerIdx;
          state.nonStrikerIdx = tmp;
          state.bowlerIdx = pickNextBowlerIdx(state.bowlerIdx, bowlers.length);
        }

        state.batterStats = batterStats;
        state.bowlerStats = bowlerStats;

        let nextStatus = 'live';
        let phaseUntil = null;
        let resultText = null;
        const inningsEnded =
          nextLegalBalls >= MAX_LEGAL_BALLS ||
          nextWickets >= MAX_WICKETS ||
          (match.innings === 2 && match.target_runs !== null && nextRuns >= match.target_runs);

        if (inningsEnded && match.innings === 1) {
          nextStatus = 'innings_break';
          phaseUntil = new Date(nowMs + INNINGS_BREAK_MS);
          state.firstInnings = {
            team: match.batting_team,
            runs: nextRuns,
            wickets: nextWickets,
            overs: scoreOvers,
            batterStats: structuredClone(batterStats),
            bowlerStats: structuredClone(bowlerStats)
          };
          inningsCompletePayload = {
            matchId: match.id,
            cycleNumber: match.cycle_number,
            innings: 1,
            battingTeam: match.batting_team,
            bowlingTeam: match.bowling_team,
            runs: nextRuns,
            wickets: nextWickets,
            overs: scoreOvers,
            batterStats: state.firstInnings.batterStats,
            bowlerStats: state.firstInnings.bowlerStats
          };
          statusEvents.push({
            type: 'status',
            matchId: match.id,
            status: 'innings_break',
            innings: 1,
            targetRuns: nextRuns + 1,
            resultText: null,
            cycleNumber: match.cycle_number
          });
        } else if (inningsEnded && match.innings === 2) {
          nextStatus = 'completed';
          phaseUntil = new Date(nowMs + POST_MATCH_PAUSE_MS);
          resultText = computeResultText(match, nextRuns, nextWickets);
          inningsCompletePayload = {
            matchId: match.id,
            cycleNumber: match.cycle_number,
            innings: 2,
            battingTeam: match.batting_team,
            bowlingTeam: match.bowling_team,
            runs: nextRuns,
            wickets: nextWickets,
            overs: scoreOvers,
            resultText,
            batterStats: structuredClone(batterStats),
            bowlerStats: structuredClone(bowlerStats)
          };
          statusEvents.push({
            type: 'status',
            matchId: match.id,
            status: 'completed',
            innings: 2,
            targetRuns: match.target_runs,
            resultText,
            cycleNumber: match.cycle_number
          });
        }

        await client.query(
          `UPDATE matches
           SET runs = $2, wickets = $3, legal_balls = $4, last_seq = $5,
               status = $6, phase_until = $7, result_text = $8,
               sim_state = $9::jsonb, updated_at = NOW()
           WHERE id = $1`,
          [
            match.id,
            nextRuns,
            nextWickets,
            nextLegalBalls,
            nextSeq,
            nextStatus,
            phaseUntil,
            resultText,
            JSON.stringify(state)
          ]
        );

        // Atomic prediction settlement inside the same transaction as the closing ball.
        if (isOverComplete || inningsEnded) {
          const settlement = await settleOverPredictions(client, {
            matchId: match.id,
            cycleNumber: match.cycle_number,
            innings: match.innings,
            overNum,
            inningsEnded
          });
          if (onOverSettled) {
            onOverSettled({
              matchId: match.id,
              cycleNumber: match.cycle_number,
              innings: match.innings,
              overNum,
              inningsEnded,
              ...settlement
            });
          }
        }

        await client.query('COMMIT');
        committedBall = formatBallRow(insertRes.rows[0], match.target_runs);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      // Broadcast ONLY after transaction COMMIT succeeded.
      for (const evt of statusEvents) {
        if (onStatus) onStatus(evt);
      }
      if (committedBall && onBall) {
        onBall(committedBall);
      }
      if (inningsCompletePayload && onInningsComplete) {
        Promise.resolve(onInningsComplete(inningsCompletePayload)).catch((err) => {
          console.error('[simulator] Innings summary hook error:', err.message);
        });
      }

      // Non-blocking periodic pruning on cycle turnover or once per 24 hours.
      const now = Date.now();
      if (shouldPruneCycle || now - lastPruneAt > PRUNE_INTERVAL_MS) {
        lastPruneAt = now;
        const cycleForPrune = shouldPruneCycle || committedBall?.cycleNumber || 1;
        pruneOldData(matchId, cycleForPrune).catch((err) => {
          console.error('[simulator] Pruning error:', err.message);
        });
      }

      return committedBall;
    });
  }

  function scheduleNext() {
    if (stopped) return;
    timer = setTimeout(async () => {
      try {
        await step();
      } catch (err) {
        console.error('[simulator] Tick error:', err.message);
      } finally {
        scheduleNext();
      }
    }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function start() {
    if (timer) return;
    stopped = false;
    scheduleNext();
  }

  function stop() {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  return { start, stop, step, prune: (cycle) => pruneOldData(matchId, cycle) };
}
