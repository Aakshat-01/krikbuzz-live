import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from './api.js';
import Scoreboard from './components/Scoreboard.jsx';
import BallFeed from './components/BallFeed.jsx';

const MATCH_ID = 'demo';
const MAX_FEED_BALLS = 60;

const CONN_LABELS = {
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
  offline: 'Offline'
};

export default function App() {
  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [connState, setConnState] = useState('connecting');

  const lastSeqRef = useRef(0);
  const wsRef = useRef(null);
  const retryTimerRef = useRef(null);
  const retryCountRef = useRef(0);
  const unmountedRef = useRef(false);

  const loadInitialState = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [matchData, ballsData] = await Promise.all([
        apiRequest('/api/matches'),
        apiRequest(`/api/matches/${MATCH_ID}/balls?since=0`)
      ]);
      const demo = (matchData.matches || []).find((m) => m.id === MATCH_ID) || null;
      const incoming = Array.isArray(ballsData.balls) ? ballsData.balls : [];

      if (demo) setMatch(demo);
      if (incoming.length > 0) {
        lastSeqRef.current = incoming[incoming.length - 1].seq;
        // Newest first in feed for effortless phone scrolling.
        setBalls(incoming.slice(-MAX_FEED_BALLS).reverse());
      } else if (demo?.lastSeq) {
        lastSeqRef.current = demo.lastSeq;
        setBalls([]);
      }
    } catch (err) {
      setError(err.message || 'Unable to load match data.');
    } finally {
      setLoading(false);
    }
  }, []);

  const connectWs = useCallback(() => {
    if (unmountedRef.current) return;
    if (wsRef.current && wsRef.current.readyState <= WebSocket.OPEN) return;

    setConnState(retryCountRef.current > 0 ? 'reconnecting' : 'connecting');
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws?matchId=${MATCH_ID}&since=${lastSeqRef.current}`;

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      retryCountRef.current = 0;
      setConnState('live');
    };

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'ball') {
        if (msg.seq <= lastSeqRef.current) return;
        lastSeqRef.current = msg.seq;

        setBalls((prev) => [msg, ...prev.filter((b) => b.seq !== msg.seq)].slice(0, MAX_FEED_BALLS));
        setMatch((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            cycleNumber: msg.cycleNumber ?? prev.cycleNumber,
            innings: msg.innings ?? prev.innings,
            runs: msg.scoreSnapshot?.runs ?? prev.runs,
            wickets: msg.scoreSnapshot?.wickets ?? prev.wickets,
            overs: msg.scoreSnapshot?.overs ?? prev.overs,
            targetRuns: msg.scoreSnapshot?.targetRuns ?? prev.targetRuns,
            lastSeq: msg.seq
          };
        });
      } else if (msg.type === 'commentary') {
        setBalls((prev) =>
          prev.map((b) =>
            b.seq === msg.seq
              ? { ...b, commentary: msg.commentary, commentarySource: msg.commentarySource }
              : b
          )
        );
      } else if (msg.type === 'status') {
        setMatch((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            status: msg.status,
            innings: msg.innings ?? prev.innings,
            targetRuns: msg.targetRuns !== undefined ? msg.targetRuns : prev.targetRuns,
            resultText: msg.resultText !== undefined ? msg.resultText : prev.resultText,
            cycleNumber: msg.cycleNumber ?? prev.cycleNumber
          };
        });
        if (msg.status === 'live') {
          apiRequest('/api/matches')
            .then((data) => {
              const updated = (data.matches || []).find((m) => m.id === MATCH_ID);
              if (updated) setMatch(updated);
            })
            .catch(() => {});
        }
      }
    };

    ws.onerror = () => {
      setConnState('reconnecting');
    };

    ws.onclose = () => {
      wsRef.current = null;
      if (unmountedRef.current) return;
      const attempt = retryCountRef.current + 1;
      retryCountRef.current = attempt;
      setConnState(attempt > 5 ? 'offline' : 'reconnecting');
      const delayMs = Math.min(10000, 1000 * Math.pow(1.5, Math.min(attempt, 6)));
      retryTimerRef.current = setTimeout(connectWs, delayMs);
    };
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    loadInitialState().then(() => {
      connectWs();
    });

    return () => {
      unmountedRef.current = true;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (wsRef.current) wsRef.current.close();
    };
  }, [loadInitialState, connectWs]);

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand">
          <span className="brand-mark">Krikbuzz Live</span>
          <span className="brand-sub">Demo Match</span>
        </div>
        <span className={`conn-pill conn-${connState}`} role="status" aria-live="polite">
          <span className="conn-dot" aria-hidden="true" />
          {CONN_LABELS[connState]}
        </span>
      </header>

      <main>
        {loading && !match && (
          <div className="panel state-box" role="status">Connecting to match centre…</div>
        )}
        {!loading && error && !match && (
          <div className="panel state-box state-error" role="alert">
            <div>{error}</div>
            <button type="button" className="btn-retry" onClick={loadInitialState}>
              Retry
            </button>
          </div>
        )}

        <Scoreboard match={match} />
        <BallFeed balls={balls} loading={loading} error={error} onRetry={loadInitialState} />
      </main>
    </div>
  );
}
