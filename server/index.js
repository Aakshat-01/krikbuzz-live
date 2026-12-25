import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config, validateConfig } from './config.js';
import { closePool, initDb } from './db.js';
import { seedAdmin } from './auth.js';
import { createApiRouter, errorHandler } from './routes.js';
import { createSimulator } from './simulator.js';
import { createWsHub } from './ws.js';
import { generateAndStoreInningsSummary, maybeUpgradeCommentaryAsync } from './ai.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.resolve(__dirname, '../dist');

export function createApp({ simulator, getWsHub } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  app.use('/api', createApiRouter({ simulator, getWsHub }));

  // Unknown API routes return clean JSON 404 instead of SPA HTML.
  app.use('/api', (_req, res) => {
    return res.status(404).json({ error: 'API route not found.' });
  });

  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
        return next();
      }
      return res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      return res.status(200).json({
        name: 'Krikbuzz Live',
        status: 'ok',
        message: 'Frontend build not found. Run npm run build to serve the UI.'
      });
    });
  }

  app.use(errorHandler);
  return app;
}

export async function startServer({
  port = config.port,
  startSimulator = true,
  simIntervalMs = config.simIntervalMs
} = {}) {
  validateConfig(config);
  await initDb();
  await seedAdmin();

  let wsHub = null;
  const simulator = createSimulator({
    matchId: 'demo',
    intervalMs: simIntervalMs,
    onBall: (ball) => {
      if (wsHub) wsHub.broadcast(ball.matchId, { type: 'ball', ...ball });
      maybeUpgradeCommentaryAsync(ball, {
        onCommentary: (evt) => {
          if (wsHub) wsHub.broadcast(evt.matchId, evt);
        }
      });
    },
    onStatus: (statusEvt) => {
      if (wsHub) wsHub.broadcast(statusEvt.matchId, statusEvt);
    },
    onInningsComplete: (payload) => {
      return generateAndStoreInningsSummary(payload, {
        onSummary: (evt) => {
          if (wsHub) wsHub.broadcast(evt.matchId, evt);
        }
      });
    }
  });

  const app = createApp({ simulator, getWsHub: () => wsHub });
  const server = http.createServer(app);
  wsHub = createWsHub(server);

  await new Promise((resolve) => {
    server.listen(port, resolve);
  });

  if (startSimulator) {
    simulator.start();
  }

  const address = server.address();
  const activePort = typeof address === 'object' && address ? address.port : port;
  console.log(`[server] Krikbuzz Live listening on http://localhost:${activePort}`);

  const close = async () => {
    simulator.stop();
    await wsHub.close();
    await new Promise((resolve) => server.close(() => resolve()));
    await closePool();
  };

  return { app, server, wsHub, simulator, port: activePort, close };
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isMainModule) {
  let instance = null;

  const shutdown = async (signal) => {
    console.log(`[server] Received ${signal}, shutting down...`);
    try {
      if (instance) await instance.close();
      process.exit(0);
    } catch (err) {
      console.error('[server] Error during shutdown:', err);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  startServer().then((srv) => {
    instance = srv;
  }).catch((err) => {
    console.error('[server] Failed to start:', err.message);
    process.exit(1);
  });
}
