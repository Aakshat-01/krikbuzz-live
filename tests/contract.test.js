import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import bcrypt from 'bcryptjs';
import { WebSocket } from 'ws';
import { config } from '../server/config.js';
import { getPool } from '../server/db.js';
import { startServer } from '../server/index.js';
import { createSimulator, pruneOldData, settleOverPredictions } from '../server/simulator.js';
import { generateAndStoreInningsSummary } from '../server/ai.js';

let srv;
let baseUrl;
let wsBaseUrl;
let fanToken;
let adminToken;
const createdEmails = [];
const createdMatchIds = [];

function waitForMessages(ws, count, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const received = [];
    const timer = setTimeout(() => {
      cleanup();
      resolve(received);
    }, timeoutMs);

    const onMessage = (raw) => {
      received.push(JSON.parse(raw.toString()));
      if (received.length >= count) {
        cleanup();
        resolve(received);
      }
    };

    const onError = (err) => {
      cleanup();
      reject(err);
    };

    const cleanup = () => {
      clearTimeout(timer);
      ws.off('message', onMessage);
      ws.off('error', onError);
    };

    ws.on('message', onMessage);
    ws.on('error', onError);
  });
}

function openWs(pathAndQuery) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBaseUrl}${pathAndQuery}`);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`WS open timeout: ${pathAndQuery}`));
    }, 5000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

before(async () => {
  if (!config.databaseUrl) {
    throw new Error('DATABASE_URL is missing. Populate .env with your Neon dev URL before running npm test.');
  }
  if (!config.jwtSecret) {
    config.jwtSecret = `test-jwt-secret-${crypto.randomBytes(16).toString('hex')}`;
  }
  // Disable background 3s ticks during deterministic contract assertions.
  srv = await startServer({ port: 0, startSimulator: false });
  baseUrl = `http://127.0.0.1:${srv.port}`;
  wsBaseUrl = `ws://127.0.0.1:${srv.port}`;

  const db = getPool();

  // Create isolated test fan and test admin (deleted cleanly in after()).
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const fanEmail = `test-fan-${stamp}@example.com`;
  const adminEmail = `test-admin-${stamp}@example.com`;
  const tempPass = crypto.randomBytes(12).toString('hex');
  createdEmails.push(fanEmail, adminEmail);

  const fanRes = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: fanEmail, password: tempPass, name: 'Suite Fan' })
  });
  fanToken = (await fanRes.json()).token;

  const adminHash = await bcrypt.hash(tempPass, 10);
  await db.query(
    `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, 'Suite Admin', 'admin')`,
    [adminEmail, adminHash]
  );
  const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: adminEmail, password: tempPass })
  });
  adminToken = (await adminLogin.json()).token;
});

after(async () => {
  const db = getPool();
  if (createdMatchIds.length > 0) {
    await db.query('DELETE FROM matches WHERE id = ANY($1::text[])', [createdMatchIds]);
  }
  if (createdEmails.length > 0) {
    await db.query('DELETE FROM users WHERE email = ANY($1::text[])', [createdEmails]);
  }
  if (srv) {
    await srv.close();
  }
});

describe('Phase A Contract Tests', () => {
  // T010: GET /api/health
  it('GET /api/health returns 200 { status: "ok" }', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body, { status: 'ok' });
  });

  // T011: POST /api/auth/signup
  it('POST /api/auth/signup creates a fan, rejects invalid input (400) and duplicate email (409)', async () => {
    const badRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email', password: '123', name: '' })
    });
    assert.equal(badRes.status, 400);

    const uniqueEmail = `phasea-fan-${Date.now()}-${Math.floor(Math.random() * 10000)}@example.com`;
    createdEmails.push(uniqueEmail);

    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: uniqueEmail,
        password: 'password123',
        name: 'Test Fan',
        role: 'admin'
      })
    });
    assert.equal(signupRes.status, 201);
    const body = await signupRes.json();
    assert.equal(typeof body.token, 'string');
    assert.ok(body.token.length > 10);
    assert.equal(body.user.email, uniqueEmail);
    assert.equal(body.user.name, 'Test Fan');
    assert.equal(body.user.role, 'fan');
    assert.equal('passwordHash' in body.user, false);
    assert.equal('password_hash' in body.user, false);

    const dupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: uniqueEmail.toUpperCase(),
        password: 'password123',
        name: 'Duplicate Fan'
      })
    });
    assert.equal(dupRes.status, 409);
  });

  // T012: POST /api/auth/login + Bearer JWT 401
  it('POST /api/auth/login returns { token, user }, rejects bad password (401), protects Bearer routes (401)', async () => {
    const uniqueEmail = `phasea-login-${Date.now()}-${Math.floor(Math.random() * 10000)}@example.com`;
    createdEmails.push(uniqueEmail);

    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: uniqueEmail, password: 'correct-password', name: 'Login Fan' })
    });
    assert.equal(signupRes.status, 201);

    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: uniqueEmail, password: 'wrong-password' })
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: uniqueEmail, password: 'correct-password' })
    });
    assert.equal(goodLogin.status, 200);
    const loginBody = await goodLogin.json();
    assert.equal(typeof loginBody.token, 'string');
    assert.equal(loginBody.user.email, uniqueEmail);
    assert.equal('password_hash' in loginBody.user, false);

    const noToken = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(noToken.status, 401);

    const badToken = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: 'Bearer not-a-valid-jwt' }
    });
    assert.equal(badToken.status, 401);

    const validToken = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${loginBody.token}` }
    });
    assert.equal(validToken.status, 200);
  });

  // T013: GET /api/matches
  it('GET /api/matches returns 200 { matches } containing the always-live "demo" match', async () => {
    const res = await fetch(`${baseUrl}/api/matches`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body.matches));
    const demo = body.matches.find((m) => m.id === 'demo');
    assert.ok(demo, 'Expected match with id "demo"');
    assert.equal(typeof demo.teamA, 'string');
    assert.equal(typeof demo.teamB, 'string');
    assert.equal(typeof demo.runs, 'number');
    assert.equal(typeof demo.wickets, 'number');
    assert.equal(typeof demo.overs, 'string');
    assert.equal(typeof demo.innings, 'number');
    assert.equal(typeof demo.status, 'string');
    assert.equal(typeof demo.lastSeq, 'number');
  });
});

describe('Phase B Contract, Simulator & WebSocket Tests', () => {
  // T024: POST /api/matches/:id/simulate auth & sequencing
  it('POST /api/matches/:id/simulate enforces admin-only (401/403) and advances seq by 1 (200)', async () => {
    const unauth = await fetch(`${baseUrl}/api/matches/demo/simulate`, { method: 'POST' });
    assert.equal(unauth.status, 401);

    const asFan = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` }
    });
    assert.equal(asFan.status, 403);

    const beforeMatches = await (await fetch(`${baseUrl}/api/matches`)).json();
    const prevSeq = beforeMatches.matches.find((m) => m.id === 'demo').lastSeq;

    const asAdmin = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(asAdmin.status, 200);
    const body = await asAdmin.json();
    assert.ok(body.ball);
    assert.equal(body.ball.seq, prevSeq + 1);
    assert.equal(body.ball.matchId, 'demo');
    assert.equal(typeof body.ball.commentary, 'string');
    assert.equal(body.ball.commentarySource, 'template');
  });

  // T023: GET /api/matches/:id/balls?since=<seq> + extras legal-ball accounting
  it('GET /api/matches/:id/balls validates since (400), unknown match (404), returns snapshot fields & counts legal balls only', async () => {
    const badSince = await fetch(`${baseUrl}/api/matches/demo/balls?since=-1`);
    assert.equal(badSince.status, 400);

    const nonNumSince = await fetch(`${baseUrl}/api/matches/demo/balls?since=abc`);
    assert.equal(nonNumSince.status, 400);

    const unknown = await fetch(`${baseUrl}/api/matches/nonexistent-id/balls?since=0`);
    assert.equal(unknown.status, 404);

    // Trigger one more ball and verify since filtering.
    const simRes = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    const simBall = (await simRes.json()).ball;

    const ballsRes = await fetch(`${baseUrl}/api/matches/demo/balls?since=${simBall.seq - 1}`);
    assert.equal(ballsRes.status, 200);
    const { balls } = await ballsRes.json();
    assert.equal(balls.length, 1);
    const b = balls[0];
    assert.equal(b.seq, simBall.seq);
    assert.ok(b.innings === 1 || b.innings === 2);
    assert.ok(b.over >= 1 && b.over <= 20);
    assert.ok(b.ball >= 1 && b.ball <= 6);
    assert.equal(typeof b.batsman, 'string');
    assert.equal(typeof b.bowler, 'string');
    assert.equal(typeof b.runsOffBat, 'number');
    assert.equal(typeof b.extrasRuns, 'number');
    assert.equal(typeof b.isLegal, 'boolean');
    assert.equal(typeof b.scoreSnapshot.runs, 'number');
    assert.equal(typeof b.scoreSnapshot.wickets, 'number');
    assert.equal(typeof b.scoreSnapshot.overs, 'string');
    assert.equal(typeof b.timestamp, 'string');

    // Verify opening-ball wide & no-ball add runs without incrementing legal ball count.
    const extrasMatchId = `test-extras-${Date.now()}`;
    createdMatchIds.push(extrasMatchId);
    const db = getPool();
    await db.query(
      `INSERT INTO matches (id, cycle_number, team_a, team_b, batting_team, bowling_team, innings, status, runs, wickets, legal_balls, last_seq, sim_state)
       VALUES ($1, 1, 'Team A', 'Team B', 'Team A', 'Team B', 1, 'live', 0, 0, 0, 0, $2::jsonb)`,
      [
        extrasMatchId,
        JSON.stringify({
          battingPlayers: ['Batter 1', 'Batter 2', 'Batter 3'],
          bowlers: ['Bowler 1', 'Bowler 2'],
          strikerIdx: 0,
          nonStrikerIdx: 1,
          nextBatterIdx: 2,
          bowlerIdx: 0,
          batterStats: {},
          bowlerStats: {}
        })
      ]
    );
    const extrasSim = createSimulator({ matchId: extrasMatchId });
    const wideBall = await extrasSim.step({
      outcomeOverride: { runsOffBat: 0, extrasType: 'wide', extrasRuns: 1, isLegal: false, isWicket: false }
    });
    assert.equal(wideBall.ball, 1); // clamped >= 1 for CHECK constraint
    assert.equal(wideBall.isLegal, false);
    assert.equal(wideBall.scoreSnapshot.runs, 1);
    assert.equal(wideBall.scoreSnapshot.overs, '0.0');

    const nbBall = await extrasSim.step({
      outcomeOverride: { runsOffBat: 4, extrasType: 'no-ball', extrasRuns: 1, isLegal: false, isWicket: false }
    });
    assert.equal(nbBall.isLegal, false);
    assert.equal(nbBall.scoreSnapshot.runs, 6);
    assert.equal(nbBall.scoreSnapshot.overs, '0.0');

    const legalBall = await extrasSim.step({
      outcomeOverride: { runsOffBat: 2, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false }
    });
    assert.equal(legalBall.isLegal, true);
    assert.equal(legalBall.scoreSnapshot.runs, 8);
    assert.equal(legalBall.scoreSnapshot.overs, '0.1');
  });

  // T025: Small WebSocket replay & deduplication test
  it('WS /ws?matchId=demo&since=<seq> delivers live balls, replays missed balls with zero gaps/duplicates', async () => {
    const startMatches = await (await fetch(`${baseUrl}/api/matches`)).json();
    const startSeq = startMatches.matches.find((m) => m.id === 'demo').lastSeq;

    const ws1 = await openWs(`/ws?matchId=demo&since=${startSeq}`);
    const livePromise = waitForMessages(ws1, 1, 8000);

    const b1 = (await (await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` }
    })).json()).ball;

    const liveMsgs = await livePromise;
    ws1.close();

    assert.equal(liveMsgs.length, 1);
    assert.equal(liveMsgs[0].type, 'ball');
    assert.equal(liveMsgs[0].seq, b1.seq);

    // Trigger 3 balls while disconnected.
    const missed = [];
    for (let i = 0; i < 3; i += 1) {
      const r = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` }
      });
      missed.push((await r.json()).ball.seq);
    }

    // Reconnect from b1.seq and verify exact ascending replay with zero gaps & zero duplicates.
    const ws2 = await openWs(`/ws?matchId=demo&since=${b1.seq}`);
    const replayed = await waitForMessages(ws2, 3, 8000);
    ws2.close();

    assert.deepEqual(replayed.map((m) => m.type), ['ball', 'ball', 'ball']);
    assert.deepEqual(replayed.map((m) => m.seq), missed);
    assert.equal(new Set(replayed.map((m) => m.seq)).size, 3);
  });

  // T026: Simulator restart recovery & retention pruning test
  it('Pruning deletes old-cycle balls (>3 completed cycles), preserves predictions and last_seq; restart resumes at last_seq+1', async () => {
    const testMatchId = `test-prune-${Date.now()}`;
    createdMatchIds.push(testMatchId);
    const db = getPool();

    const userRes = await db.query(
      'SELECT id FROM users WHERE email = $1',
      [createdEmails[0]]
    );
    const userId = userRes.rows[0].id;

    await db.query(
      `INSERT INTO matches (id, cycle_number, team_a, team_b, batting_team, bowling_team, innings, status, runs, wickets, legal_balls, last_seq, sim_state)
       VALUES ($1, 6, 'Team A', 'Team B', 'Team A', 'Team B', 1, 'live', 0, 0, 0, 100, $2::jsonb)`,
      [
        testMatchId,
        JSON.stringify({
          battingPlayers: ['Batter 1', 'Batter 2', 'Batter 3'],
          bowlers: ['Bowler 1', 'Bowler 2'],
          strikerIdx: 0,
          nonStrikerIdx: 1,
          nextBatterIdx: 2,
          bowlerIdx: 0,
          batterStats: {},
          bowlerStats: {}
        })
      ]
    );

    // Cycle 1 (should be pruned when currentCycle=6 -> cutoff=3), Cycle 5 (should be retained).
    await db.query(
      `INSERT INTO balls (match_id, cycle_number, seq, innings, over_num, ball_num, batsman, bowler, runs_off_bat, extras_runs, is_legal, score_runs, score_wickets, score_overs, commentary)
       VALUES
         ($1, 1, 90, 1, 1, 1, 'Batter 1', 'Bowler 1', 0, 0, true, 0, 0, '0.1', 'Old cycle ball'),
         ($1, 5, 100, 1, 1, 1, 'Batter 1', 'Bowler 1', 4, 0, true, 4, 0, '0.1', 'Recent cycle ball')`,
      [testMatchId]
    );
    await db.query(
      `INSERT INTO predictions (match_id, cycle_number, user_id, innings, over_num, bucket, points_awarded, settled, status)
       VALUES ($1, 1, $2, 1, 1, '0-5', 10, true, 'won')`,
      [testMatchId, userId]
    );

    const pruneRes = await pruneOldData(testMatchId, 6, db);
    assert.equal(pruneRes.deletedBalls, 1);

    const remainingBalls = await db.query(
      'SELECT cycle_number, seq FROM balls WHERE match_id = $1 ORDER BY seq ASC',
      [testMatchId]
    );
    assert.deepEqual(remainingBalls.rows, [{ cycle_number: 5, seq: 100 }]);

    const remainingPreds = await db.query(
      'SELECT points_awarded FROM predictions WHERE match_id = $1',
      [testMatchId]
    );
    assert.equal(remainingPreds.rows.length, 1);
    assert.equal(remainingPreds.rows[0].points_awarded, 10);

    // Simulate restart by creating a brand new simulator instance and stepping once.
    const restartedSim = createSimulator({ matchId: testMatchId });
    const nextBall = await restartedSim.step();
    assert.equal(nextBall.seq, 101);
  });
});

describe('Phase C Predictions, Leaderboard & Chat Contract Tests', () => {
  // T034: POST /api/matches/:id/predictions + settlement + void
  it('POST /api/matches/:id/predictions enforces auth, validation, wrong-innings, paused, duplicate, lock, settlement and void', async () => {
    const db = getPool();
    const matchId = `test-pred-${Date.now()}`;
    createdMatchIds.push(matchId);

    const simState = JSON.stringify({
      battingPlayers: ['Batter 1', 'Batter 2', 'Batter 3', 'Batter 4'],
      bowlers: ['Bowler 1', 'Bowler 2'],
      strikerIdx: 0,
      nonStrikerIdx: 1,
      nextBatterIdx: 2,
      bowlerIdx: 0,
      batterStats: {},
      bowlerStats: {}
    });

    await db.query(
      `INSERT INTO matches (id, cycle_number, team_a, team_b, batting_team, bowling_team, innings, status, runs, wickets, legal_balls, last_seq, sim_state)
       VALUES ($1, 1, 'Team A', 'Team B', 'Team A', 'Team B', 1, 'innings_break', 120, 4, 120, 0, $2::jsonb)`,
      [matchId, simState]
    );

    const unauth = await fetch(`${baseUrl}/api/matches/${matchId}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ innings: 1, over: 2, bucket: '6-10' })
    });
    assert.equal(unauth.status, 401);

    const badBucket = await fetch(`${baseUrl}/api/matches/${matchId}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 1, over: 2, bucket: '100+' })
    });
    assert.equal(badBucket.status, 400);

    const badOver = await fetch(`${baseUrl}/api/matches/${matchId}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 1, over: 0, bucket: '0-5' })
    });
    assert.equal(badOver.status, 400);

    const paused = await fetch(`${baseUrl}/api/matches/${matchId}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 1, over: 2, bucket: '6-10' })
    });
    assert.equal(paused.status, 409);
    assert.equal((await paused.json()).code, 'MATCH_PAUSED');

    // Switch to live innings 1 with 0 balls bowled.
    await db.query(
      `UPDATE matches SET status = 'live', runs = 0, wickets = 0, legal_balls = 0 WHERE id = $1`,
      [matchId]
    );

    const wrongInn = await fetch(`${baseUrl}/api/matches/${matchId}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 2, over: 1, bucket: '6-10' })
    });
    assert.equal(wrongInn.status, 409);
    assert.equal((await wrongInn.json()).code, 'WRONG_INNINGS');

    // Valid pick for over 1 (winning once we bowl 6 runs incl. wide) & over 5 (void on early innings end).
    const okPred = await fetch(`${baseUrl}/api/matches/${matchId}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' })
    });
    assert.equal(okPred.status, 201);
    const predBody = await okPred.json();
    assert.equal(predBody.prediction.settled, false);
    assert.equal(predBody.prediction.status, 'pending');

    const dupPred = await fetch(`${baseUrl}/api/matches/${matchId}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' })
    });
    assert.equal(dupPred.status, 409);
    assert.equal((await dupPred.json()).code, 'DUPLICATE_PREDICTION');

    const futurePred = await fetch(`${baseUrl}/api/matches/${matchId}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 1, over: 5, bucket: '11+' })
    });
    assert.equal(futurePred.status, 201);

    // Start over 1 with a wide (1 extra) + 4 + 2 = 7 runs -> bucket "6-10".
    const sim = createSimulator({ matchId });
    await sim.step({ outcomeOverride: { runsOffBat: 0, extrasType: 'wide', extrasRuns: 1, isLegal: false, isWicket: false } });

    const lockedPred = await fetch(`${baseUrl}/api/matches/${matchId}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '11+' })
    });
    assert.equal(lockedPred.status, 409);
    assert.equal((await lockedPred.json()).code, 'OVER_LOCKED');

    await sim.step({ outcomeOverride: { runsOffBat: 4, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false } });
    await sim.step({ outcomeOverride: { runsOffBat: 2, extrasType: null, extrasRuns: 0, isLegal: true, isWicket: false } });

    const client = await db.connect();
    try {
      await settleOverPredictions(client, { matchId, cycleNumber: 1, innings: 1, overNum: 1, inningsEnded: true });
    } finally {
      client.release();
    }

    const mine = await (await fetch(`${baseUrl}/api/matches/${matchId}/predictions/me`, {
      headers: { Authorization: `Bearer ${fanToken}` }
    })).json();
    const ov1 = mine.predictions.find((p) => p.over === 1);
    const ov5 = mine.predictions.find((p) => p.over === 5);

    assert.equal(ov1.settled, true);
    assert.equal(ov1.status, 'won');
    assert.equal(ov1.actualRuns, 7);
    assert.equal(ov1.pointsAwarded, 10);

    assert.equal(ov5.settled, true);
    assert.equal(ov5.status, 'void');
    assert.equal(ov5.pointsAwarded, 0);
  });

  // T035: GET /api/matches/:id/leaderboard cumulative + tie-break
  it('GET /api/matches/:id/leaderboard ranks cumulative points DESC, correctPicks DESC, name ASC', async () => {
    const unknown = await fetch(`${baseUrl}/api/matches/missing-match/leaderboard`);
    assert.equal(unknown.status, 404);

    const db = getPool();
    const matchId = `test-lb-${Date.now()}`;
    createdMatchIds.push(matchId);

    const stamp = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const e1 = `lb-zara-${stamp}@example.com`;
    const e2 = `lb-amit-${stamp}@example.com`;
    const e3 = `lb-top-${stamp}@example.com`;
    createdEmails.push(e1, e2, e3);
    const pwHash = await bcrypt.hash('pass1234', 10);

    const u1 = (await db.query(`INSERT INTO users (email, password_hash, name, role) VALUES ($1,$2,'Zara','fan') RETURNING id`, [e1, pwHash])).rows[0].id;
    const u2 = (await db.query(`INSERT INTO users (email, password_hash, name, role) VALUES ($1,$2,'Amit','fan') RETURNING id`, [e2, pwHash])).rows[0].id;
    const u3 = (await db.query(`INSERT INTO users (email, password_hash, name, role) VALUES ($1,$2,'Vikram','fan') RETURNING id`, [e3, pwHash])).rows[0].id;

    await db.query(
      `INSERT INTO matches (id, cycle_number, team_a, team_b, batting_team, bowling_team, innings, status, runs, wickets, legal_balls, last_seq, sim_state)
       VALUES ($1, 2, 'Team A', 'Team B', 'Team A', 'Team B', 1, 'live', 0, 0, 0, 0, '{}'::jsonb)`,
      [matchId]
    );

    // Vikram: 20 pts across cycles 1 & 2; Amit & Zara tied at 10 pts (1 correct) -> Amit before Zara.
    await db.query(
      `INSERT INTO predictions (match_id, cycle_number, user_id, innings, over_num, bucket, actual_runs, points_awarded, settled, status)
       VALUES
         ($1, 1, $2, 1, 1, '0-5', 3, 10, true, 'won'),
         ($1, 2, $2, 1, 1, '6-10', 8, 10, true, 'won'),
         ($1, 1, $3, 1, 1, '0-5', 2, 10, true, 'won'),
         ($1, 1, $4, 1, 1, '0-5', 2, 10, true, 'won'),
         ($1, 1, $4, 1, 2, '11+', 4, 0, true, 'lost')`,
      [matchId, u3, u2, u1]
    );

    const res = await fetch(`${baseUrl}/api/matches/${matchId}/leaderboard`);
    assert.equal(res.status, 200);
    const { leaderboard } = await res.json();
    assert.deepEqual(
      leaderboard.map((r) => ({ name: r.name, points: r.points, correctPicks: r.correctPicks })),
      [
        { name: 'Vikram', points: 20, correctPicks: 2 },
        { name: 'Amit', points: 10, correctPicks: 1 },
        { name: 'Zara', points: 10, correctPicks: 1 }
      ]
    );
  });

  // T036: POST /api/matches/:id/chat rate limit + Layer-1 moderation + WS broadcast
  it('POST /api/matches/:id/chat enforces auth, validation, moderation (422, not broadcast/counted), WS type=chat, and 5/10s rate limit (429)', async () => {
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const chatEmail = `chat-fan-${stamp}@example.com`;
    createdEmails.push(chatEmail);

    const signup = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: chatEmail, password: 'chatpass123', name: 'Chat Fan' })
    });
    const chatToken = (await signup.json()).token;

    const unauth = await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Hello' })
    });
    assert.equal(unauth.status, 401);

    const emptyMsg = await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chatToken}` },
      body: JSON.stringify({ text: '   ' })
    });
    assert.equal(emptyMsg.status, 400);

    const longMsg = await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chatToken}` },
      body: JSON.stringify({ text: 'a'.repeat(501) })
    });
    assert.equal(longMsg.status, 400);

    // Connect WS starting at current demo seq so we only observe live chat events.
    const matchesData = await (await fetch(`${baseUrl}/api/matches`)).json();
    const curSeq = matchesData.matches.find((m) => m.id === 'demo').lastSeq;
    const ws = await openWs(`/ws?matchId=demo&since=${curSeq}`);
    const receivedChat = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'chat') receivedChat.push(m);
    });

    // Abusive message must be blocked (422), never broadcast, never consume the 5-msg quota.
    const blocked = await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chatToken}` },
      body: JSON.stringify({ text: 'you are a fucking idiot' })
    });
    assert.equal(blocked.status, 422);
    assert.equal((await blocked.json()).code, 'MODERATION_BLOCKED');

    // Send 5 valid messages (must all succeed with 201 and moderated: true).
    const sentIds = [];
    for (let i = 1; i <= 5; i += 1) {
      const ok = await fetch(`${baseUrl}/api/matches/demo/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chatToken}` },
        body: JSON.stringify({ text: `Great shot #${i}` })
      });
      assert.equal(ok.status, 201);
      const body = await ok.json();
      assert.equal(body.message.moderated, true);
      sentIds.push(body.message.id);
    }

    // 6th message within 10s must return 429 RATE_LIMITED.
    const limited = await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chatToken}` },
      body: JSON.stringify({ text: 'One too many!' })
    });
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).code, 'RATE_LIMITED');

    await new Promise((r) => setTimeout(r, 300));
    ws.close();

    assert.equal(receivedChat.length, 5);
    assert.ok(receivedChat.every((m) => m.type === 'chat'));
    assert.ok(receivedChat.every((m) => !m.text.includes('idiot')));

    // Clean up synthetic chat rows so live demo chat stays clean.
    const db = getPool();
    await db.query('DELETE FROM chat_messages WHERE id = ANY($1::bigint[])', [sentIds]);
  });
});

describe('Phase D AI Commentary, Grounded Ask & G2 Summary Tests', () => {
  // T049: POST /api/matches/:id/ask validation, grounding refusal & offline fallback
  it('POST /api/matches/:id/ask validates input (400/404), falls back cleanly with no key, and refuses out-of-context questions when live', async () => {
    const empty = await fetch(`${baseUrl}/api/matches/demo/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: '   ' })
    });
    assert.equal(empty.status, 400);

    const tooLong = await fetch(`${baseUrl}/api/matches/demo/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'q'.repeat(301) })
    });
    assert.equal(tooLong.status, 400);

    const missing = await fetch(`${baseUrl}/api/matches/does-not-exist/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'What is the score?' })
    });
    assert.equal(missing.status, 404);

    // Offline fallback check (simulate missing LLM key).
    const savedKey = config.groqApiKey;
    config.groqApiKey = '';
    try {
      const fbRes = await fetch(`${baseUrl}/api/matches/demo/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'What is the current score?' })
      });
      assert.equal(fbRes.status, 200);
      const fbBody = await fbRes.json();
      assert.equal(typeof fbBody.answer, 'string');
      assert.match(fbBody.answer, /temporarily unavailable/i);
      assert.match(fbBody.answer, /\d+\/\d+/);
    } finally {
      config.groqApiKey = savedKey;
    }

    // Live Groq grounding & refusal check when GROQ_API_KEY is configured.
    if (savedKey) {
      const scoreRes = await fetch(`${baseUrl}/api/matches/demo/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'What is the current score and overs?' })
      });
      assert.equal(scoreRes.status, 200);
      const scoreBody = await scoreRes.json();
      assert.equal(typeof scoreBody.answer, 'string');
      assert.ok(scoreBody.answer.length > 5);

      const oocRes = await fetch(`${baseUrl}/api/matches/demo/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'Who won the 2011 Cricket World Cup final?' })
      });
      assert.equal(oocRes.status, 200);
      const oocBody = await oocRes.json();
      assert.equal(typeof oocBody.answer, 'string');
      assert.match(oocBody.answer, /(does not contain|not in|unavailable|don't have|do not have)/i);
      assert.doesNotMatch(oocBody.answer, /\bIndia\b/i);
    }
  });

  // T050: Non-blocking commentary fallback when Groq is disabled
  it('Delivery broadcast never blocks when Groq is disabled and persists deterministic template commentary', async () => {
    const savedKey = config.groqApiKey;
    config.groqApiKey = '';
    try {
      const t0 = Date.now();
      const res = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` }
      });
      const elapsed = Date.now() - t0;
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ball.commentarySource, 'template');
      assert.ok(body.ball.commentary.length > 5);
      assert.ok(elapsed < 5000, `Expected non-blocking response, took ${elapsed}ms`);
    } finally {
      config.groqApiKey = savedKey;
    }
  });

  // T042: G2 innings summary deterministic fallback stores exactly 3 highlights
  it('G2 generateAndStoreInningsSummary persists exactly 3 highlights with template fallback', async () => {
    const db = getPool();
    const matchId = `test-g2-${Date.now()}`;
    createdMatchIds.push(matchId);
    await db.query(
      `INSERT INTO matches (id, cycle_number, team_a, team_b, batting_team, bowling_team, innings, status, runs, wickets, legal_balls, last_seq, sim_state)
       VALUES ($1, 1, 'Team A', 'Team B', 'Team A', 'Team B', 1, 'innings_break', 155, 6, 120, 0, '{}'::jsonb)`,
      [matchId]
    );

    const savedKey = config.groqApiKey;
    config.groqApiKey = '';
    try {
      const result = await generateAndStoreInningsSummary({
        matchId,
        cycleNumber: 1,
        innings: 1,
        battingTeam: 'Team A',
        bowlingTeam: 'Team B',
        runs: 155,
        wickets: 6,
        overs: '20.0',
        batterStats: { 'Aarav Sharma': { runs: 64, balls: 42, fours: 6, sixes: 2, out: true } },
        bowlerStats: { 'Arjun Sethi': { wickets: 3, runs: 24, legalBalls: 24 } }
      });
      assert.equal(result.source, 'template');
      assert.equal(result.highlights.length, 3);
      assert.match(result.highlights[0], /155\/6/);

      const dbRow = await db.query(
        'SELECT highlights, source FROM innings_summaries WHERE match_id = $1',
        [matchId]
      );
      assert.equal(dbRow.rows.length, 1);
      assert.equal(dbRow.rows[0].highlights.length, 3);
    } finally {
      config.groqApiKey = savedKey;
    }
  });
});
