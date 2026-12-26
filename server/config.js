import 'dotenv/config';

const nodeEnv = process.env.NODE_ENV || 'development';
const isProd = nodeEnv === 'production';

function readPositiveInt(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export const config = {
  nodeEnv,
  isProd,
  port: readPositiveInt('PORT', 3000),
  databaseUrl: (process.env.DATABASE_URL || '').trim(),
  jwtSecret: (process.env.JWT_SECRET || '').trim(),
  jwtExpiresIn: '24h',
  adminEmail: (process.env.ADMIN_EMAIL || '').trim().toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD || '',
  adminName: (process.env.ADMIN_NAME || 'Demo Admin').trim(),
  groqApiKey: (process.env.GROQ_API_KEY || '').trim(),
  groqModel: (process.env.GROQ_MODEL || 'openai/gpt-oss-20b').trim(),
  groqAskModel: (process.env.GROQ_ASK_MODEL || 'openai/gpt-oss-120b').trim(),
  groqCommentaryMaxPerMin: readPositiveInt('GROQ_COMMENTARY_MAX_PER_MIN', 4),
  groqCommentaryMaxPerDay: readPositiveInt('GROQ_COMMENTARY_MAX_PER_DAY', 60),
  simIntervalMs: readPositiveInt('SIM_INTERVAL_MS', 3000)
};

export function validateConfig(cfg = config) {
  const missing = [];
  if (!cfg.databaseUrl) missing.push('DATABASE_URL');
  if (!cfg.jwtSecret) missing.push('JWT_SECRET');

  if (cfg.isProd) {
    if (!cfg.adminEmail) missing.push('ADMIN_EMAIL');
    if (!cfg.adminPassword) missing.push('ADMIN_PASSWORD');
  } else if (!cfg.adminEmail || !cfg.adminPassword) {
    console.warn(
      '[config] ADMIN_EMAIL/ADMIN_PASSWORD not set; skipping admin seed in non-production mode.'
    );
  }

  if (!cfg.groqApiKey) {
    console.warn(
      '[config] GROQ_API_KEY not set; AI features will use deterministic fallback mode.'
    );
  }

  if (missing.length > 0) {
    throw new Error(`Missing required environment variable(s): ${missing.join(', ')}`);
  }
}
