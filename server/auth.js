import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Router } from 'express';
import { config } from './config.js';
import { getPool } from './db.js';

const BCRYPT_ROUNDS = 10;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function sanitizeUser(row) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role
  };
}

function signToken(user) {
  return jwt.sign(
    { sub: user.id, email: user.email, name: user.name, role: user.role },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn }
  );
}

export async function seedAdmin() {
  if (!config.adminEmail || !config.adminPassword) {
    return null;
  }

  const db = getPool();
  const existing = await db.query(
    'SELECT id, email, name, role FROM users WHERE email = $1',
    [config.adminEmail]
  );

  if (existing.rows.length > 0) {
    return existing.rows[0];
  }

  const passwordHash = await bcrypt.hash(config.adminPassword, BCRYPT_ROUNDS);
  const inserted = await db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, $2, $3, 'admin')
     ON CONFLICT (email) DO NOTHING
     RETURNING id, email, name, role`,
    [config.adminEmail, passwordHash, config.adminName]
  );

  return inserted.rows[0] || null;
}

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required.' });
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    return res.status(401).json({ error: 'Authentication token missing.' });
  }

  try {
    const payload = jwt.verify(token, config.jwtSecret);
    req.user = {
      id: payload.sub,
      email: payload.email,
      name: payload.name,
      role: payload.role
    };
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token.' });
  }
}

export function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required.' });
  }
  return next();
}

export function createAuthRouter() {
  const router = Router();

  router.post('/signup', async (req, res, next) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';

      if (!email || !EMAIL_PATTERN.test(email)) {
        return res.status(400).json({ error: 'A valid email address is required.' });
      }
      if (password.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters.' });
      }
      if (!name || name.length > 80) {
        return res.status(400).json({ error: 'Name is required (1-80 characters).' });
      }

      const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
      const db = getPool();

      const inserted = await db.query(
        `INSERT INTO users (email, password_hash, name, role)
         VALUES ($1, $2, $3, 'fan')
         RETURNING id, email, name, role`,
        [email, passwordHash, name]
      );

      const user = sanitizeUser(inserted.rows[0]);
      const token = signToken(user);
      return res.status(201).json({ token, user });
    } catch (err) {
      if (err?.code === '23505') {
        return res.status(409).json({ error: 'An account with this email already exists.' });
      }
      return next(err);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!email || !password) {
        return res.status(401).json({ error: 'Invalid email or password.' });
      }

      const db = getPool();
      const result = await db.query(
        'SELECT id, email, password_hash, name, role FROM users WHERE email = $1',
        [email]
      );

      if (result.rows.length === 0) {
        return res.status(401).json({ error: 'Invalid email or password.' });
      }

      const row = result.rows[0];
      const match = await bcrypt.compare(password, row.password_hash);
      if (!match) {
        return res.status(401).json({ error: 'Invalid email or password.' });
      }

      const user = sanitizeUser(row);
      const token = signToken(user);
      return res.status(200).json({ token, user });
    } catch (err) {
      return next(err);
    }
  });

  // Simple helper for contract verification of protected Bearer routes.
  router.get('/me', requireAuth, (req, res) => {
    return res.status(200).json({ user: req.user });
  });

  return router;
}
