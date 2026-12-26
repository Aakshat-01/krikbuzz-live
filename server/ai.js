import { config } from './config.js';
import { formatOvers, getPool } from './db.js';

const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const MILESTONE_TEAM_SCORES = [50, 100, 150, 200, 250];
const MILESTONE_BATTER_SCORES = [50, 100];

const GROUNDING_SYSTEM_PROMPT =
  "You are a factual cricket match assistant for Krikbuzz Live. Answer the user's question ONLY using the JSON match data provided below. Do NOT use outside cricket knowledge, do NOT guess future outcomes, and do NOT invent players, stats, or events. If the provided match data does not contain the answer, reply plainly: 'The stored match data does not contain that information.' Keep answers concise (1-3 sentences).";

// In-memory budget tracker so background commentary never starves /ask or moderation.
const commentaryCalls = []; // timestamps in ms
let commentaryCooldownUntil = 0;

function pruneCommentaryBudget(nowMs) {
  const dayCutoff = nowMs - 24 * 60 * 60 * 1000;
  while (commentaryCalls.length > 0 && commentaryCalls[0] <= dayCutoff) {
    commentaryCalls.shift();
  }
}

export function canCallCommentary(nowMs = Date.now()) {
  if (!config.groqApiKey) return false;
  if (nowMs < commentaryCooldownUntil) return false;
  pruneCommentaryBudget(nowMs);

  const minCutoff = nowMs - 60_000;
  let lastMinCount = 0;
  for (let i = commentaryCalls.length - 1; i >= 0; i -= 1) {
    if (commentaryCalls[i] > minCutoff) lastMinCount += 1;
    else break;
  }

  return (
    lastMinCount < config.groqCommentaryMaxPerMin &&
    commentaryCalls.length < config.groqCommentaryMaxPerDay
  );
}

function recordCommentaryCall(nowMs = Date.now()) {
  commentaryCalls.push(nowMs);
}

export async function callGroqChat({
  model = config.groqModel,
  messages,
  temperature = 0.2,
  maxTokens = 300,
  timeoutMs = 3000,
  isCommentary = false
}) {
  if (!config.groqApiKey) {
    throw Object.assign(new Error('GROQ_API_KEY not configured'), { code: 'NO_KEY' });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(GROQ_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.groqApiKey}`
      },
      body: JSON.stringify({
        model,
        messages,
        temperature,
        max_tokens: maxTokens,
        reasoning_effort: 'low'
      }),
      signal: controller.signal
    });

    if (res.status === 429) {
      const retryAfterSec = Number.parseInt(res.headers.get('retry-after') || '60', 10);
      const waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 60_000;
      if (isCommentary) {
        commentaryCooldownUntil = Date.now() + waitMs;
      }
      const errBody = await res.text().catch(() => '');
      console.error(`[groq] HTTP 429 rate limit (model=${model}): ${errBody.slice(0, 300)}`);
      throw Object.assign(new Error('Groq rate limit reached'), { status: 429, code: 'RATE_LIMITED' });
    }

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      console.error(`[groq] HTTP ${res.status} error (model=${model}): ${errBody.slice(0, 300)}`);
      throw Object.assign(new Error(`Groq API error (${res.status})`), { status: res.status });
    }

    const data = await res.json();
    const choice = data?.choices?.[0];
    const content = choice?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      console.error(
        `[groq] Empty content (model=${model}, finish_reason=${choice?.finish_reason || 'unknown'}, completion_tokens=${data?.usage?.completion_tokens ?? 'n/a'})`
      );
      throw new Error('Empty Groq response');
    }
    return content.trim();
  } catch (err) {
    if (err?.name === 'AbortError') {
      console.error(`[groq] Request timed out after ${timeoutMs}ms (model=${model})`);
    } else if (!err?.status && err?.message !== 'Empty Groq response' && err?.code !== 'NO_KEY') {
      console.error(`[groq] Request failed (model=${model}): ${err.message}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function isHighValueBallEvent(ball, prevRuns = 0, prevBatterRuns = 0, nextBatterRuns = 0) {
  if (ball.isWicket) return true;
  if (ball.runsOffBat === 4 || ball.runsOffBat === 6) return true;

  const curRuns = ball.scoreSnapshot?.runs ?? 0;
  for (const m of MILESTONE_TEAM_SCORES) {
    if (prevRuns < m && curRuns >= m) return true;
  }
  for (const m of MILESTONE_BATTER_SCORES) {
    if (prevBatterRuns < m && nextBatterRuns >= m) return true;
  }

  return false;
}

export function maybeUpgradeCommentaryAsync(ball, { onCommentary } = {}) {
  if (!config.groqApiKey) return;
  const totalAdded = (ball.runsOffBat || 0) + (ball.extrasRuns || 0);
  const prevRuns = Math.max(0, (ball.scoreSnapshot?.runs ?? 0) - totalAdded);
  if (!isHighValueBallEvent(ball, prevRuns)) return;
  if (!canCallCommentary()) return;

  recordCommentaryCall();

  const ballData = {
    batsman: ball.batsman,
    bowler: ball.bowler,
    runsOffBat: ball.runsOffBat,
    extrasType: ball.extrasType,
    extrasRuns: ball.extrasRuns,
    isWicket: ball.isWicket,
    wicket: ball.wicket,
    score: `${ball.scoreSnapshot?.runs}/${ball.scoreSnapshot?.wickets}`,
    overs: ball.scoreSnapshot?.overs
  };

  // Fire-and-forget: never blocks or delays the live "type: ball" broadcast.
  callGroqChat({
    model: config.groqModel,
    messages: [
      {
        role: 'system',
        content:
          'Write ONE punchy single-sentence cricket commentary line (max 22 words) describing ONLY the exact ball JSON given. Do not invent fielders, stadiums, or stats not in the JSON.'
      },
      { role: 'user', content: JSON.stringify(ballData) }
    ],
    temperature: 0.4,
    maxTokens: 300,
    timeoutMs: 3000,
    isCommentary: true
  })
    .then(async (line) => {
      const cleaned = line.replace(/^["']|["']$/g, '').trim();
      if (!cleaned) return;
      const db = getPool();
      await db.query(
        `UPDATE balls SET commentary = $3, commentary_source = 'ai'
         WHERE match_id = $1 AND seq = $2`,
        [ball.matchId, ball.seq, cleaned]
      );
      if (onCommentary) {
        onCommentary({
          type: 'commentary',
          matchId: ball.matchId,
          seq: ball.seq,
          commentary: cleaned,
          commentarySource: 'ai'
        });
      }
    })
    .catch(() => {
      // Deterministic template commentary already persisted & broadcast — fail silently.
    });
}

function buildTopStats(batterStats = {}, bowlerStats = {}) {
  const topBatters = Object.entries(batterStats)
    .map(([name, s]) => ({ name, runs: s.runs || 0, balls: s.balls || 0, fours: s.fours || 0, sixes: s.sixes || 0, out: Boolean(s.out) }))
    .sort((a, b) => b.runs - a.runs || a.balls - b.balls)
    .slice(0, 4);

  const topBowlers = Object.entries(bowlerStats)
    .map(([name, s]) => ({ name, wickets: s.wickets || 0, runs: s.runs || 0, overs: formatOvers(s.legalBalls || 0) }))
    .sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)
    .slice(0, 4);

  return { topBatters, topBowlers };
}

export async function askMatch(matchId, question) {
  const db = getPool();
  const matchRes = await db.query('SELECT * FROM matches WHERE id = $1', [matchId]);
  if (matchRes.rows.length === 0) {
    throw Object.assign(new Error('Match not found.'), { status: 404 });
  }

  const match = matchRes.rows[0];
  const state = match.sim_state || {};
  const overs = formatOvers(match.legal_balls);
  const { topBatters, topBowlers } = buildTopStats(state.batterStats, state.bowlerStats);

  const ballsRes = await db.query(
    `SELECT seq, innings, over_num, ball_num, batsman, bowler, runs_off_bat,
            extras_type, extras_runs, is_wicket, wicket_type, score_runs, score_wickets, score_overs
     FROM balls
     WHERE match_id = $1 AND cycle_number = $2
     ORDER BY seq DESC
     LIMIT 12`,
    [matchId, match.cycle_number]
  );

  const predSummaryRes = await db.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE settled = TRUE)::int AS settled
     FROM predictions
     WHERE match_id = $1`,
    [matchId]
  );

  const lbRes = await db.query(
    `SELECT u.name, COALESCE(SUM(p.points_awarded), 0)::int AS points
     FROM users u
     JOIN predictions p ON p.user_id = u.id
     WHERE p.match_id = $1
     GROUP BY u.id, u.name
     ORDER BY points DESC, u.name ASC
     LIMIT 3`,
    [matchId]
  );

  const context = {
    matchId: match.id,
    cycleNumber: match.cycle_number,
    teamA: match.team_a,
    teamB: match.team_b,
    battingTeam: match.batting_team,
    bowlingTeam: match.bowling_team,
    innings: match.innings,
    status: match.status,
    score: `${match.runs}/${match.wickets}`,
    overs,
    targetRuns: match.target_runs,
    resultText: match.result_text,
    firstInnings: state.firstInnings
      ? {
          team: state.firstInnings.team,
          score: `${state.firstInnings.runs}/${state.firstInnings.wickets}`,
          overs: state.firstInnings.overs
        }
      : null,
    topBatters,
    topBowlers,
    recentBalls: ballsRes.rows.reverse().map((b) => ({
      overBall: `${b.over_num - 1}.${b.ball_num}`,
      innings: b.innings,
      batsman: b.batsman,
      bowler: b.bowler,
      runsOffBat: b.runs_off_bat,
      extras: b.extras_type ? `${b.extras_type} (+${b.extras_runs})` : null,
      wicket: b.is_wicket ? b.wicket_type : null,
      scoreAfter: `${b.score_runs}/${b.score_wickets} (${b.score_overs})`
    })),
    predictionsSummary: predSummaryRes.rows[0] || { total: 0, settled: 0 },
    leaderboardTop3: lbRes.rows
  };

  if (!config.groqApiKey) {
    return {
      answer: `AI Q&A is temporarily unavailable (no LLM key configured); from stored match data: ${match.batting_team} ${match.runs}/${match.wickets} (${overs} ov), status: ${match.status}${match.target_runs ? `, target: ${match.target_runs}` : ''}.`
    };
  }

  try {
    const answer = await callGroqChat({
      model: config.groqAskModel,
      messages: [
        { role: 'system', content: GROUNDING_SYSTEM_PROMPT },
        {
          role: 'user',
          content: `Match Data JSON:\n${JSON.stringify(context)}\n\nFan Question: ${question}`
        }
      ],
      temperature: 0,
      maxTokens: 800,
      timeoutMs: 6000
    });
    return { answer };
  } catch {
    return {
      answer: `AI Q&A is temporarily unavailable; from stored match data: ${match.batting_team} ${match.runs}/${match.wickets} (${overs} ov), status: ${match.status}${match.target_runs ? `, target: ${match.target_runs}` : ''}.`
    };
  }
}

export function buildTemplateInningsHighlights(payload) {
  const { topBatters, topBowlers } = buildTopStats(payload.batterStats, payload.bowlerStats);
  const topBat = topBatters[0];
  const topBowl = topBowlers[0];

  const h1 = `${payload.battingTeam} finished on ${payload.runs}/${payload.wickets} in ${payload.overs} overs.`;
  const h2 = topBat
    ? `Top scorer: ${topBat.name} with ${topBat.runs} off ${topBat.balls} balls (${topBat.fours}x4, ${topBat.sixes}x6).`
    : 'No individual batting milestone recorded in this innings.';
  const h3 = topBowl
    ? `Pick of the bowlers: ${topBowl.name} (${topBowl.wickets}/${topBowl.runs} in ${topBowl.overs} ov).`
    : `${payload.bowlingTeam} completed the bowling effort cleanly.`;

  return [h1, h2, h3];
}

export async function generateAndStoreInningsSummary(payload, { onSummary } = {}) {
  const fallback = buildTemplateInningsHighlights(payload);
  let highlights = fallback;
  let source = 'template';

  if (config.groqApiKey) {
    try {
      const { topBatters, topBowlers } = buildTopStats(payload.batterStats, payload.bowlerStats);
      const raw = await callGroqChat({
        model: config.groqModel,
        messages: [
          {
            role: 'system',
            content:
              'Return a JSON array of EXACTLY 3 concise cricket innings highlight strings using ONLY the stats provided. No markdown, no extra keys, no invented facts.'
          },
          {
            role: 'user',
            content: JSON.stringify({
              battingTeam: payload.battingTeam,
              bowlingTeam: payload.bowlingTeam,
              innings: payload.innings,
              runs: payload.runs,
              wickets: payload.wickets,
              overs: payload.overs,
              resultText: payload.resultText || null,
              topBatters,
              topBowlers
            })
          }
        ],
        temperature: 0.2,
        maxTokens: 600,
        timeoutMs: 5000
      });

      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length === 3 && parsed.every((x) => typeof x === 'string' && x.trim())) {
        highlights = parsed.map((x) => x.trim());
        source = 'ai';
      }
    } catch {
      highlights = fallback;
      source = 'template';
    }
  }

  const db = getPool();
  await db.query(
    `INSERT INTO innings_summaries (match_id, cycle_number, innings, highlights, source)
     VALUES ($1, $2, $3, $4::jsonb, $5)
     ON CONFLICT (match_id, cycle_number, innings) DO NOTHING`,
    [payload.matchId, payload.cycleNumber, payload.innings, JSON.stringify(highlights), source]
  );

  if (onSummary) {
    onSummary({
      type: 'summary',
      matchId: payload.matchId,
      cycleNumber: payload.cycleNumber,
      innings: payload.innings,
      highlights,
      source
    });
  }

  return { highlights, source };
}
