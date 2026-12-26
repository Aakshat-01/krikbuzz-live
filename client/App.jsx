import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest, getStoredToken, setStoredToken } from './api.js';
import Scoreboard from './components/Scoreboard.jsx';
import BallFeed from './components/BallFeed.jsx';
import AuthBar from './components/AuthBar.jsx';
import Predictions from './components/Predictions.jsx';
import Leaderboard from './components/Leaderboard.jsx';
import Chat from './components/Chat.jsx';
import AskMatch from './components/AskMatch.jsx';

const MATCH_ID = 'demo';
const MAX_FEED_BALLS = 60;

const CONN_LABELS = {
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
  offline: 'Offline'
};

const TABS = [
  { id: 'feed', label: 'Feed' },
  { id: 'predict', label: 'Predict' },
  { id: 'leaderboard', label: 'Ranks' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask' }
];

const DESK_TABS = TABS.filter((t) => t.id !== 'feed');

function useIsDesktop() {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 960px)').matches : false
  );

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 960px)');
    const onChange = (e) => setIsDesktop(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return isDesktop;
}

export default function App() {
  const isDesktop = useIsDesktop();
  const [activeTab, setActiveTab] = useState('feed');
  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [connState, setConnState] = useState('connecting');

  const [user, setUser] = useState(null);
  const [predictions, setPredictions] = useState([]);
  const [predsLoading, setPredsLoading] = useState(false);
  const [predsError, setPredsError] = useState('');

  const [leaderboard, setLeaderboard] = useState([]);
  const [lbLoading, setLbLoading] = useState(false);
  const [lbError, setLbError] = useState('');

  const [chatMessages, setChatMessages] = useState([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState('');

  const lastSeqRef = useRef(0);
  const wsRef = useRef(null);
  const retryTimerRef = useRef(null);
  const retryCountRef = useRef(0);
  const unmountedRef = useRef(false);
  const userRef = useRef(null);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const loadLeaderboard = useCallback(async () => {
    setLbLoading(true);
    setLbError('');
    try {
      const data = await apiRequest(`/api/matches/${MATCH_ID}/leaderboard`);
      setLeaderboard(Array.isArray(data.leaderboard) ? data.leaderboard : []);
    } catch (err) {
      setLbError(err.message || 'Unable to load leaderboard.');
    } finally {
      setLbLoading(false);
    }
  }, []);

  const loadPredictions = useCallback(async (activeUser) => {
    const targetUser = activeUser !== undefined ? activeUser : userRef.current;
    if (!targetUser) {
      setPredictions([]);
      return;
    }
    setPredsLoading(true);
    setPredsError('');
    try {
      const data = await apiRequest(`/api/matches/${MATCH_ID}/predictions/me`);
      setPredictions(Array.isArray(data.predictions) ? data.predictions : []);
    } catch (err) {
      setPredsError(err.message || 'Unable to load your predictions.');
    } finally {
      setPredsLoading(false);
    }
  }, []);

  const loadChat = useCallback(async () => {
    setChatLoading(true);
    setChatError('');
    try {
      const data = await apiRequest(`/api/matches/${MATCH_ID}/chat`);
      setChatMessages(Array.isArray(data.messages) ? data.messages : []);
    } catch (err) {
      setChatError(err.message || 'Unable to load chat.');
    } finally {
      setChatLoading(false);
    }
  }, []);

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

        if (msg.isLegal && msg.ball === 6) {
          loadLeaderboard();
          if (userRef.current) loadPredictions(userRef.current);
        }
      } else if (msg.type === 'chat') {
        setChatMessages((prev) => {
          if (prev.some((m) => m.id === msg.id)) return prev;
          return [...prev, msg].slice(-80);
        });
      } else if (msg.type === 'commentary') {
        setBalls((prev) =>
          prev.map((b) =>
            b.seq === msg.seq
              ? { ...b, commentary: msg.commentary, commentarySource: msg.commentarySource }
              : b
          )
        );
      } else if (msg.type === 'summary') {
        setMatch((prev) => {
          if (!prev || msg.cycleNumber !== prev.cycleNumber) return prev;
          const existing = Array.isArray(prev.inningsSummaries) ? prev.inningsSummaries : [];
          const filtered = existing.filter((s) => s.innings !== msg.innings);
          return {
            ...prev,
            inningsSummaries: [
              ...filtered,
              { innings: msg.innings, highlights: msg.highlights, source: msg.source }
            ].sort((a, b) => a.innings - b.innings)
          };
        });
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
        loadLeaderboard();
        if (userRef.current) loadPredictions(userRef.current);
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
  }, [loadLeaderboard, loadPredictions]);

  useEffect(() => {
    const token = getStoredToken();
    if (!token) return;
    apiRequest('/api/auth/me', { token })
      .then((data) => {
        setUser(data.user);
        loadPredictions(data.user);
      })
      .catch(() => {
        setStoredToken('');
      });
  }, [loadPredictions]);

  useEffect(() => {
    unmountedRef.current = false;
    loadInitialState().then(() => {
      connectWs();
    });
    loadLeaderboard();
    loadChat();

    return () => {
      unmountedRef.current = true;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (wsRef.current) wsRef.current.close();
    };
  }, [loadInitialState, connectWs, loadLeaderboard, loadChat]);

  function handleAuth(token, authUser) {
    setStoredToken(token);
    setUser(authUser);
    loadPredictions(authUser);
  }

  function handleLogout() {
    setStoredToken('');
    setUser(null);
    setPredictions([]);
  }

  const shownTabs = isDesktop ? DESK_TABS : TABS;
  const effectivePanelTab = isDesktop && activeTab === 'feed' ? 'predict' : activeTab;
  const activeTabIdx = Math.max(0, shownTabs.findIndex((t) => t.id === effectivePanelTab));

  const summaryBlock = Array.isArray(match?.inningsSummaries) && match.inningsSummaries.length > 0 && (
    <section className="panel summary-panel" aria-label="Innings summaries">
      <div className="panel-header">
        <div className="panel-title-wrap">
          <h2 className="panel-title">Innings Highlights</h2>
          <span className="panel-sub">Cycle {match.cycleNumber}</span>
        </div>
      </div>
      <div className="panel-body summary-list">
        {match.inningsSummaries.map((s) => (
          <div key={s.innings} className="summary-card">
            <div className="summary-head">
              <strong>Innings {s.innings}</strong>
              <span className={`source-tag ${s.source === 'ai' ? 'source-ai' : ''}`}>
                {s.source === 'ai' ? 'AI' : 'Template'}
              </span>
            </div>
            <ul>
              {(s.highlights || []).map((h, i) => (
                <li key={i}>{h}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );

  const renderPanelContent = (tabId) => {
    if (tabId === 'feed') {
      return (
        <>
          {summaryBlock}
          <BallFeed balls={balls} loading={loading} error={error} onRetry={loadInitialState} />
        </>
      );
    }
    if (tabId === 'predict') {
      return (
        <Predictions
          match={match}
          user={user}
          predictions={predictions}
          loading={predsLoading}
          error={predsError}
          onSubmitted={() => {
            loadPredictions(user);
            loadLeaderboard();
          }}
        />
      );
    }
    if (tabId === 'leaderboard') {
      return (
        <Leaderboard
          rows={leaderboard}
          loading={lbLoading}
          error={lbError}
          onRetry={loadLeaderboard}
          currentUserId={user?.id}
        />
      );
    }
    if (tabId === 'chat') {
      return (
        <Chat
          matchId={MATCH_ID}
          user={user}
          messages={chatMessages}
          loading={chatLoading}
          error={chatError}
          onRetry={loadChat}
        />
      );
    }
    return <AskMatch matchId={MATCH_ID} />;
  };

  return (
    <div className="app-root">
      <header className="broadcast-bar">
        <div className="broadcast-inner">
          <div className="brand">
            <span className="brand-crest" aria-hidden="true">K</span>
            <span className="brand-mark">Krikbuzz</span>
            <span className="brand-live-word">Live</span>
          </div>
          <span className={`conn-pill conn-${connState}`} role="status" aria-live="polite">
            <span className="conn-dot" aria-hidden="true" />
            {CONN_LABELS[connState]}
          </span>
        </div>
      </header>

      <div className="app-shell">
        <div className="mount-enter">
          <AuthBar user={user} onAuth={handleAuth} onLogout={handleLogout} />
        </div>

        <main>
          {loading && !match && (
            <div className="panel skeleton-stack mount-enter mount-delay-1" role="status">
              <span className="sr-only">Connecting to match centre…</span>
              <div className="skeleton-bar skeleton-short" aria-hidden="true" />
              <div className="skeleton-bar skeleton-lg" aria-hidden="true" />
              <div className="skeleton-bar skeleton-med" aria-hidden="true" />
            </div>
          )}
          {!loading && error && !match && (
            <div className="panel state-box state-error" role="alert">
              <div>{error}</div>
              <button type="button" className="btn-retry" onClick={loadInitialState}>
                Retry
              </button>
            </div>
          )}

          <Scoreboard match={match} recentBalls={balls} />

          <div className={`workspace-grid ${isDesktop ? 'is-desktop' : ''}`}>
            {isDesktop && (
              <div className="workspace-feed mount-enter mount-delay-1">
                {summaryBlock}
                <BallFeed balls={balls} loading={loading} error={error} onRetry={loadInitialState} />
              </div>
            )}

            <div className="workspace-desk mount-enter mount-delay-2">
              <nav
                className={`tab-bar ${isDesktop ? 'tab-bar-4' : 'tab-bar-5'}`}
                aria-label="Match centre sections"
                role="tablist"
              >
                <span
                  className="tab-indicator"
                  aria-hidden="true"
                  style={{ transform: `translateX(${activeTabIdx * 100}%)` }}
                />
                {shownTabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={effectivePanelTab === tab.id}
                    className={`tab-btn ${effectivePanelTab === tab.id ? 'active' : ''}`}
                    onClick={() => setActiveTab(tab.id)}
                  >
                    {tab.label}
                  </button>
                ))}
              </nav>

              <div key={effectivePanelTab} className="tab-panel-enter">
                {renderPanelContent(effectivePanelTab)}
              </div>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
