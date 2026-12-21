import pg from 'pg';
import { config } from './config.js';

const { Pool } = pg;

export const TEAM_A = {
  name: 'Mumbai Meteors',
  players: [
    'Aarav Sharma',
    'Rohan Kulkarni',
    'Vikram Iyer',
    'Dev Patel',
    'Kabir Nair',
    'Siddharth Rao',
    'Arnav Mehta',
    'Kunal Deshmukh',
    'Nikhil Joshi',
    'Prateek Verma',
    'Yashwant More'
  ],
  bowlers: ['Arnav Mehta', 'Kunal Deshmukh', 'Nikhil Joshi', 'Prateek Verma', 'Yashwant More']
};

export const TEAM_B = {
  name: 'Delhi Dynamos',
  players: [
    'Karan Malhotra',
    'Ishan Kapoor',
    'Rishabh Bhatia',
    'Aditya Khanna',
    'Arjun Sethi',
    'Manav Gill',
    'Tanmay Grover',
    'Harsh Vardhan',
    'Varun Chawla',
    'Samar Bedi',
    'Rahul Tewari'
  ],
  bowlers: ['Arjun Sethi', 'Harsh Vardhan', 'Varun Chawla', 'Samar Bedi', 'Rahul Tewari']
};

function createInitialSimState(battingTeam = TEAM_A, bowlingTeam = TEAM_B) {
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
    firstInnings: null
  };
}

let pool = null;

export function getPool() {
  if (!pool) {
    const needsSsl =
      config.databaseUrl.includes('neon.tech') ||
      config.databaseUrl.includes('sslmode=require') ||
      config.isProd;

    pool = new Pool({
      connectionString: config.databaseUrl,
      ssl: needsSsl ? { rejectUnauthorized: false } : false,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000
    });

    // Prevent idle Neon disconnects from crashing the single Node process.
    pool.on('error', (err) => {
      console.error('[db] Unexpected idle pool error:', err.message);
    });
  }
  return pool;
}

export async function closePool() {
  if (pool) {
    const active = pool;
    pool = null;
    await active.end();
  }
}

export function formatOvers(legalBalls) {
  const completed = Math.floor(legalBalls / 6);
  const rem = legalBalls % 6;
  return `${completed}.${rem}`;
}

export async function initDb() {
  const db = getPool();

  await db.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('fan', 'admin')) DEFAULT 'fan',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      cycle_number INTEGER NOT NULL DEFAULT 1,
      team_a TEXT NOT NULL,
      team_b TEXT NOT NULL,
      batting_team TEXT NOT NULL,
      bowling_team TEXT NOT NULL,
      innings INTEGER NOT NULL CHECK (innings IN (1, 2)) DEFAULT 1,
      status TEXT NOT NULL CHECK (status IN ('live', 'innings_break', 'completed')) DEFAULT 'live',
      target_runs INTEGER NULL,
      runs INTEGER NOT NULL DEFAULT 0,
      wickets INTEGER NOT NULL DEFAULT 0,
      legal_balls INTEGER NOT NULL DEFAULT 0,
      last_seq INTEGER NOT NULL DEFAULT 0,
      result_text TEXT NULL,
      phase_until TIMESTAMPTZ NULL,
      sim_state JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS balls (
      id BIGSERIAL PRIMARY KEY,
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      cycle_number INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      innings INTEGER NOT NULL CHECK (innings IN (1, 2)),
      over_num INTEGER NOT NULL CHECK (over_num BETWEEN 1 AND 20),
      ball_num INTEGER NOT NULL CHECK (ball_num BETWEEN 1 AND 6),
      batsman TEXT NOT NULL,
      bowler TEXT NOT NULL,
      runs_off_bat INTEGER NOT NULL DEFAULT 0,
      extras_type TEXT NULL CHECK (extras_type IN ('wide', 'no-ball')),
      extras_runs INTEGER NOT NULL DEFAULT 0,
      is_legal BOOLEAN NOT NULL,
      is_wicket BOOLEAN NOT NULL DEFAULT FALSE,
      wicket_type TEXT NULL,
      dismissed_player TEXT NULL,
      score_runs INTEGER NOT NULL,
      score_wickets INTEGER NOT NULL,
      score_overs TEXT NOT NULL,
      commentary TEXT NOT NULL,
      commentary_source TEXT NOT NULL DEFAULT 'template' CHECK (commentary_source IN ('template', 'ai')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (match_id, seq)
    );

    CREATE INDEX IF NOT EXISTS idx_balls_match_cycle_innings_over
      ON balls (match_id, cycle_number, innings, over_num);

    CREATE TABLE IF NOT EXISTS predictions (
      id SERIAL PRIMARY KEY,
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      cycle_number INTEGER NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      innings INTEGER NOT NULL CHECK (innings IN (1, 2)),
      over_num INTEGER NOT NULL CHECK (over_num BETWEEN 1 AND 20),
      bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
      actual_runs INTEGER NULL,
      points_awarded INTEGER NOT NULL DEFAULT 0,
      settled BOOLEAN NOT NULL DEFAULT FALSE,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'won', 'lost', 'void')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, match_id, cycle_number, innings, over_num)
    );

    CREATE INDEX IF NOT EXISTS idx_predictions_match_user
      ON predictions (match_id, user_id);

    CREATE TABLE IF NOT EXISTS chat_messages (
      id BIGSERIAL PRIMARY KEY,
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_name TEXT NOT NULL,
      text TEXT NOT NULL,
      moderated BOOLEAN NOT NULL DEFAULT TRUE,
      moderation_note TEXT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_chat_match_created
      ON chat_messages (match_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS innings_summaries (
      id SERIAL PRIMARY KEY,
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      cycle_number INTEGER NOT NULL,
      innings INTEGER NOT NULL CHECK (innings IN (1, 2)),
      highlights JSONB NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('ai', 'template')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (match_id, cycle_number, innings)
    );
  `);

  await ensureDemoMatch();
}

export async function ensureDemoMatch(client = getPool()) {
  const existing = await client.query('SELECT * FROM matches WHERE id = $1', ['demo']);
  if (existing.rows.length > 0) return existing.rows[0];

  const simState = createInitialSimState(TEAM_A, TEAM_B);
  const inserted = await client.query(
    `INSERT INTO matches (
      id, cycle_number, team_a, team_b, batting_team, bowling_team,
      innings, status, target_runs, runs, wickets, legal_balls, last_seq,
      result_text, phase_until, sim_state
    )
    VALUES ('demo', 1, $1, $2, $1, $2, 1, 'live', NULL, 0, 0, 0, 0, NULL, NULL, $3::jsonb)
    ON CONFLICT (id) DO NOTHING
    RETURNING *`,
    [TEAM_A.name, TEAM_B.name, JSON.stringify(simState)]
  );

  if (inserted.rows.length > 0) return inserted.rows[0];
  const retry = await client.query('SELECT * FROM matches WHERE id = $1', ['demo']);
  return retry.rows[0];
}
