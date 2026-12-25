import { WebSocket, WebSocketServer } from 'ws';
import { getPool } from './db.js';
import { formatBallRow } from './simulator.js';

const HEARTBEAT_INTERVAL_MS = 25_000;
const MAX_BUFFERED_BYTES = 1_048_576; // 1 MB slow-client backpressure guard.

function parseSince(raw) {
  if (raw === null || raw === '') return 0;
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function safeSend(client, payloadJson) {
  if (client.ws.readyState !== WebSocket.OPEN) return false;
  if (client.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
    client.ws.terminate();
    return false;
  }
  client.ws.send(payloadJson);
  return true;
}

export function createWsHub(server) {
  const wss = new WebSocketServer({ noServer: true });
  const rooms = new Map(); // matchId -> Set<clientRecord>

  function removeClient(matchId, client) {
    const room = rooms.get(matchId);
    if (!room) return;
    room.delete(client);
    if (room.size === 0) rooms.delete(matchId);
  }

  function broadcast(matchId, message) {
    const room = rooms.get(matchId);
    if (!room || room.size === 0) return;

    const payloadJson = JSON.stringify(message);
    for (const client of room) {
      if (client.state === 'replaying' && message.type === 'ball') {
        // Buffer live balls during initial DB replay so ordering is strictly monotonic with no gaps.
        client.pendingBuffer.push(message);
        continue;
      }
      if (message.type === 'ball') {
        if (message.seq <= client.lastSentSeq) continue;
        if (safeSend(client, payloadJson)) {
          client.lastSentSeq = message.seq;
        }
      } else {
        safeSend(client, payloadJson);
      }
    }
  }

  async function handleConnection(ws, matchId, sinceSeq) {
    const client = {
      ws,
      matchId,
      state: 'replaying',
      lastSentSeq: sinceSeq,
      pendingBuffer: [],
      missedPongs: 0
    };

    ws.on('pong', () => {
      client.missedPongs = 0;
    });

    ws.on('close', () => {
      removeClient(matchId, client);
    });

    ws.on('error', () => {
      removeClient(matchId, client);
    });

    // Register socket into replaying room BEFORE querying DB so no commit slips past.
    if (!rooms.has(matchId)) rooms.set(matchId, new Set());
    rooms.get(matchId).add(client);

    try {
      const db = getPool();
      const matchRes = await db.query(
        'SELECT id, target_runs FROM matches WHERE id = $1',
        [matchId]
      );
      if (matchRes.rows.length === 0) {
        removeClient(matchId, client);
        ws.close(1008, 'Unknown matchId');
        return;
      }

      const targetRuns = matchRes.rows[0].target_runs;
      const replayRes = await db.query(
        `SELECT * FROM balls
         WHERE match_id = $1 AND seq > $2
         ORDER BY seq ASC`,
        [matchId, sinceSeq]
      );

      for (const row of replayRes.rows) {
        const ball = formatBallRow(row, targetRuns);
        if (ball.seq <= client.lastSentSeq) continue;
        const msg = { type: 'ball', ...ball };
        if (!safeSend(client, JSON.stringify(msg))) return;
        client.lastSentSeq = ball.seq;
      }

      // Drain buffered live balls in ascending order, skipping any already replayed.
      client.pendingBuffer.sort((a, b) => a.seq - b.seq);
      for (const buffered of client.pendingBuffer) {
        if (buffered.seq <= client.lastSentSeq) continue;
        if (!safeSend(client, JSON.stringify(buffered))) return;
        client.lastSentSeq = buffered.seq;
      }
      client.pendingBuffer = [];
      client.state = 'live';
    } catch (err) {
      console.error('[ws] Replay failed:', err.message);
      removeClient(matchId, client);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1011, 'Replay error');
      }
    }
  }

  server.on('upgrade', (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      socket.destroy();
      return;
    }

    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }

    const matchId = (url.searchParams.get('matchId') || '').trim();
    const sinceSeq = parseSince(url.searchParams.get('since'));

    wss.handleUpgrade(req, socket, head, (ws) => {
      if (!matchId) {
        ws.close(1008, 'Missing matchId');
        return;
      }
      if (sinceSeq === null) {
        ws.close(1008, 'Invalid since parameter');
        return;
      }
      handleConnection(ws, matchId, sinceSeq);
    });
  });

  const heartbeat = setInterval(() => {
    for (const [matchId, room] of rooms.entries()) {
      for (const client of room) {
        if (client.ws.readyState !== WebSocket.OPEN) {
          removeClient(matchId, client);
          continue;
        }
        if (client.missedPongs >= 2) {
          removeClient(matchId, client);
          client.ws.terminate();
          continue;
        }
        client.missedPongs += 1;
        client.ws.ping();
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  function close() {
    clearInterval(heartbeat);
    for (const ws of wss.clients) {
      try {
        ws.close(1001, 'Server shutting down');
      } catch {
        ws.terminate();
      }
    }
    return new Promise((resolve) => wss.close(() => resolve()));
  }

  function clientCount(matchId) {
    return matchId ? (rooms.get(matchId)?.size || 0) : wss.clients.size;
  }

  return { broadcast, close, clientCount };
}
