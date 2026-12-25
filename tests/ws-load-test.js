import { WebSocket } from 'ws';

const CLIENTS_TOTAL = 50;
const CLIENTS_TO_DROP = 15;
const LIVE_WAIT_BALLS = 3;
const DISCONNECT_HOLD_MS = 10_500;
const MAX_ALLOWED_LATENCY_MS = 1000;

function usageAndExit() {
  console.error('Usage: node tests/ws-load-test.js <baseUrl>');
  console.error('Example: node tests/ws-load-test.js http://localhost:3000');
  process.exit(1);
}

const rawBase = (process.argv[2] || '').trim().replace(/\/+$/, '');
if (!rawBase || !/^https?:\/\//.test(rawBase)) {
  usageAndExit();
}

const wsBase = rawBase.replace(/^http/, 'ws');

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

// Estimate (serverNow - localNow) via RTT midpoint from HTTP Date header.
async function estimateClockOffsetMs() {
  const samples = [];
  for (let i = 0; i < 3; i += 1) {
    const t0 = Date.now();
    const res = await fetch(`${rawBase}/api/health`);
    const t1 = Date.now();
    if (!res.ok) throw new Error(`/api/health returned ${res.status}`);
    const dateHdr = res.headers.get('date');
    if (dateHdr) {
      const serverMs = new Date(dateHdr).getTime();
      if (Number.isFinite(serverMs)) {
        const midpoint = (t0 + t1) / 2;
        samples.push(serverMs - midpoint);
      }
    }
  }
  if (samples.length === 0) return 0;
  samples.sort((a, b) => a - b);
  // HTTP Date has 1-second resolution; treat small offsets (<1500ms) conservatively.
  const median = samples[Math.floor(samples.length / 2)];
  return Math.abs(median) < 1500 ? 0 : median;
}

function connectClient(id, sinceSeq, clockOffsetMs, state) {
  return new Promise((resolve, reject) => {
    state.ws = null;
    const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=${sinceSeq}`);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`Client #${id} timed out connecting`));
    }, 15_000);

    ws.once('open', () => {
      clearTimeout(timer);
      state.ws = ws;
      resolve(state);
    });

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.type !== 'ball') return;

      const receiveLocalMs = Date.now();
      state.allSeqs.push(msg.seq);
      if (state.seen.has(msg.seq)) {
        state.duplicates.push(msg.seq);
      } else {
        state.seen.add(msg.seq);
      }

      if (state.lastSeq !== null && msg.seq !== state.lastSeq + 1) {
        if (msg.seq > state.lastSeq + 1) {
          state.gaps.push({ expected: state.lastSeq + 1, got: msg.seq });
        } else {
          state.outOfOrder.push({ prev: state.lastSeq, got: msg.seq });
        }
      }

      state.lastSeq = Math.max(state.lastSeq ?? msg.seq, msg.seq);

      if (state.trackLatency && msg.timestamp) {
        const sentMs = new Date(msg.timestamp).getTime();
        if (Number.isFinite(sentMs)) {
          const estServerNow = receiveLocalMs + clockOffsetMs;
          const latencyMs = Math.max(0, estServerNow - sentMs);
          // Skip historical replayed balls if they arrived far after timestamp.
          if (!state.inReplayWindow) {
            state.latenciesMs.push(latencyMs);
          }
        }
      }
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      state.errors.push(err.message);
      if (!state.ws) reject(err);
    });
  });
}

function makeClientState(id, sinceSeq, inReplayWindow = false) {
  return {
    id,
    ws: null,
    seen: new Set(),
    allSeqs: [],
    duplicates: [],
    gaps: [],
    outOfOrder: [],
    errors: [],
    latenciesMs: [],
    lastSeq: sinceSeq,
    trackLatency: true,
    inReplayWindow
  };
}

async function main() {
  console.log(`[load-test] Target: ${rawBase}`);
  const clockOffsetMs = await estimateClockOffsetMs();
  console.log(`[load-test] Clock offset estimate: ${clockOffsetMs}ms`);

  const matchesRes = await fetch(`${rawBase}/api/matches`);
  if (!matchesRes.ok) throw new Error(`/api/matches returned ${matchesRes.status}`);
  const matchesBody = await matchesRes.json();
  const demo = (matchesBody.matches || []).find((m) => m.id === 'demo');
  if (!demo) throw new Error('Match "demo" not found');

  const startSeq = demo.lastSeq;
  console.log(`[load-test] Starting from demo lastSeq=${startSeq}, opening ${CLIENTS_TOTAL} clients...`);

  // Phase 1: Open 50 simultaneous clients starting at current lastSeq.
  const clients = Array.from({ length: CLIENTS_TOTAL }, (_, i) =>
    makeClientState(i + 1, startSeq, false)
  );
  await Promise.all(
    clients.map((c) => connectClient(c.id, startSeq, clockOffsetMs, c))
  );
  console.log(`[load-test] Connected ${clients.filter((c) => c.ws?.readyState === WebSocket.OPEN).length}/${CLIENTS_TOTAL} clients.`);

  // Wait for LIVE_WAIT_BALLS deliveries across all clients (~9-12s at 3s cadence).
  const deadline1 = Date.now() + 30_000;
  while (Date.now() < deadline1) {
    const minReceived = Math.min(...clients.map((c) => c.seen.size));
    if (minReceived >= LIVE_WAIT_BALLS) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  const fanoutLatencies = clients.flatMap((c) => c.latenciesMs).sort((a, b) => a - b);
  const p50 = percentile(fanoutLatencies, 50);
  const p95 = percentile(fanoutLatencies, 95);
  const maxLat = fanoutLatencies.length ? fanoutLatencies[fanoutLatencies.length - 1] : -1;
  const phase1Dupes = clients.reduce((sum, c) => sum + c.duplicates.length, 0);
  const phase1Gaps = clients.reduce((sum, c) => sum + c.gaps.length, 0);
  const phase1OOO = clients.reduce((sum, c) => sum + c.outOfOrder.length, 0);
  const phase1Min = Math.min(...clients.map((c) => c.seen.size));

  console.log(
    `[load-test] Phase 1 (50-client fan-out): minBalls=${phase1Min}, p50=${p50}ms, p95=${p95}ms, max=${maxLat}ms, gaps=${phase1Gaps}, dupes=${phase1Dupes}, outOfOrder=${phase1OOO}`
  );

  // Phase 2: Disconnect 15 clients for ~10.5s while simulator keeps ticking, then reconnect with since=<lastSeq>.
  const dropped = clients.slice(0, CLIENTS_TO_DROP);
  const staying = clients.slice(CLIENTS_TO_DROP);
  const dropSnapshots = dropped.map((c) => ({ id: c.id, lastSeqBeforeDrop: c.lastSeq, state: c }));

  console.log(`[load-test] Phase 2: Dropping ${CLIENTS_TO_DROP} clients for ${DISCONNECT_HOLD_MS}ms...`);
  for (const d of dropped) {
    d.ws.close();
  }

  await new Promise((r) => setTimeout(r, DISCONNECT_HOLD_MS));

  const targetSeqAfterDrop = Math.max(...staying.map((c) => c.lastSeq));
  console.log(`[load-test] Reconnecting ${CLIENTS_TO_DROP} clients (staying reached seq=${targetSeqAfterDrop})...`);

  await Promise.all(
    dropSnapshots.map((snap) => {
      snap.state.inReplayWindow = true;
      return connectClient(snap.id, snap.lastSeqBeforeDrop, clockOffsetMs, snap.state);
    })
  );

  // Wait for reconnected clients to catch up AND receive at least 1 additional live ball.
  const catchupTarget = targetSeqAfterDrop + 1;
  const deadline2 = Date.now() + 20_000;
  while (Date.now() < deadline2) {
    const allCaughtUp = dropped.every((c) => c.lastSeq >= catchupTarget);
    if (allCaughtUp) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  for (const c of clients) {
    try {
      c.ws?.close();
    } catch {
      // Ignore close race.
    }
  }

  const totalDupes = clients.reduce((sum, c) => sum + c.duplicates.length, 0);
  const totalGaps = clients.reduce((sum, c) => sum + c.gaps.length, 0);
  const totalOOO = clients.reduce((sum, c) => sum + c.outOfOrder.length, 0);
  const minAfterReconnect = Math.min(...dropped.map((c) => c.lastSeq));
  const maxAfterReconnect = Math.max(...dropped.map((c) => c.lastSeq));

  console.log(
    `[load-test] Phase 2 (15-client reconnect replay): target>=${catchupTarget}, reconnectedMinSeq=${minAfterReconnect}, reconnectedMaxSeq=${maxAfterReconnect}, totalGaps=${totalGaps}, totalDupes=${totalDupes}, totalOutOfOrder=${totalOOO}`
  );

  const latencyOk = fanoutLatencies.length > 0 && p95 <= MAX_ALLOWED_LATENCY_MS;
  const strictOk =
    phase1Min >= LIVE_WAIT_BALLS &&
    minAfterReconnect >= catchupTarget &&
    totalGaps === 0 &&
    totalDupes === 0 &&
    totalOOO === 0 &&
    latencyOk;

  if (!strictOk) {
    console.error('[load-test] FAIL — one or more thresholds not met.');
    process.exitCode = 1;
  } else {
    console.log('[load-test] PASS — 50-client fan-out (<1s p95) and 15-client reconnect replay verified with 0 gaps, 0 duplicates.');
  }
}

main().catch((err) => {
  console.error('[load-test] Fatal error:', err.message);
  process.exit(1);
});
