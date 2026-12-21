import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { config } from '../server/config.js';
import { getPool } from '../server/db.js';
import { startServer } from '../server/index.js';

let srv;
let baseUrl;
const createdEmails = [];

before(async () => {
  if (!config.databaseUrl) {
    throw new Error('DATABASE_URL is missing. Populate .env with your Neon dev URL before running npm test.');
  }
  if (!config.jwtSecret) {
    config.jwtSecret = `test-jwt-secret-${crypto.randomBytes(16).toString('hex')}`;
  }
  srv = await startServer({ port: 0 });
  baseUrl = `http://127.0.0.1:${srv.port}`;
});

after(async () => {
  if (createdEmails.length > 0) {
    const db = getPool();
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
        role: 'admin' // server must ignore client-supplied role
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

    // Protected route rejects missing token and invalid token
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
