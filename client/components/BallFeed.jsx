import React, { useEffect, useState } from 'react';

// Track seen seqs and user-toggled overs outside component lifecycle so tab switches preserve state.
const seenLiveSeqs = new Set();
let feedHydrated = false;
const userOverOverrides = new Map(); // overKey -> boolean (true = pinned open, false = pinned closed)

function chipInfo(ball) {
  if (ball.isWicket) return { label: 'W', className: 'ball-chip chip-wicket', isBoundary: false };
  if (ball.extrasType === 'wide') return { label: 'Wd', className: 'ball-chip chip-extra', isBoundary: false };
  if (ball.extrasType === 'no-ball') return { label: 'Nb', className: 'ball-chip chip-extra', isBoundary: false };
  if (ball.runsOffBat === 6) return { label: '6', className: 'ball-chip chip-six', isBoundary: true };
  if (ball.runsOffBat === 4) return { label: '4', className: 'ball-chip chip-four', isBoundary: true };
  if (ball.runsOffBat === 0) return { label: '0', className: 'ball-chip chip-dot', isBoundary: false };
  return { label: String(ball.runsOffBat), className: 'ball-chip chip-run', isBoundary: false };
}

function formatBallLabel(ball) {
  if (ball.isLegal) return `${ball.over - 1}.${ball.ball}`;
  return `${ball.over - 1}.${ball.ball}+`;
}

function groupBallsByOver(balls) {
  const groups = [];
  for (const ball of balls) {
    const key = `${ball.cycleNumber}-${ball.innings}-${ball.over}`;
    const last = groups.length > 0 ? groups[groups.length - 1] : null;
    if (!last || last.key !== key) {
      groups.push({
        key,
        cycleNumber: ball.cycleNumber,
        innings: ball.innings,
        over: ball.over,
        runs: 0,
        wickets: 0,
        balls: []
      });
    }
    const target = groups[groups.length - 1];
    target.balls.push(ball);
    target.runs += (ball.runsOffBat || 0) + (ball.extrasRuns || 0);
    if (ball.isWicket) target.wickets += 1;
  }
  return groups;
}

export default function BallFeed({ balls, loading, error, onRetry }) {
  const [, forceUpdate] = useState(0);

  // Commit seen seqs inside useEffect so React StrictMode double-render stays deterministic.
  useEffect(() => {
    if (balls.length === 0) return;
    if (!feedHydrated) {
      feedHydrated = true;
    }
    for (const b of balls) {
      seenLiveSeqs.add(b.seq);
    }
  }, [balls]);

  const overGroups = groupBallsByOver(balls);

  function toggleOver(key, currentlyOpen) {
    userOverOverrides.set(key, !currentlyOpen);
    forceUpdate((n) => n + 1);
  }

  return (
    <section className="panel" aria-label="Ball-by-ball commentary">
      <div className="panel-header">
        <div className="panel-title-wrap">
          <h2 className="panel-title">Ball-by-Ball Commentary</h2>
          <span className="panel-sub">Real-time feed</span>
        </div>
        <span className="panel-meta">{balls.length} balls</span>
      </div>

      {loading && balls.length === 0 && (
        <div className="skeleton-stack" role="status">
          <span className="sr-only">Loading live feed…</span>
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="skeleton-row" aria-hidden="true">
              <div className="skeleton-bar" />
              <div className="skeleton-bar skeleton-chip" />
              <div className="skeleton-bar skeleton-med" />
            </div>
          ))}
        </div>
      )}

      {!loading && error && balls.length === 0 && (
        <div className="state-box state-error" role="alert">
          <div>{error}</div>
          {onRetry && (
            <button type="button" className="btn-retry" onClick={onRetry}>
              Retry
            </button>
          )}
        </div>
      )}

      {!loading && !error && balls.length === 0 && (
        <div className="state-box">Waiting for the first delivery…</div>
      )}

      {overGroups.length > 0 && (
        <div className="over-groups">
          {overGroups.map((group, gIdx) => {
            const isLatestOver = gIdx === 0;
            const isOpen = userOverOverrides.has(group.key)
              ? userOverOverrides.get(group.key)
              : isLatestOver;
            const panelId = `over-panel-${group.key}`;
            const summaryLabel =
              group.wickets > 0
                ? `${group.runs} run${group.runs === 1 ? '' : 's'}, ${group.wickets} wicket${group.wickets === 1 ? '' : 's'}`
                : `${group.runs} run${group.runs === 1 ? '' : 's'}`;

            return (
              <div key={group.key} className={`over-section ${isOpen ? 'is-open' : ''}`}>
                <button
                  type="button"
                  className="over-toggle"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() => toggleOver(group.key, isOpen)}
                >
                  <span className="over-toggle-title">
                    <span className="over-name">Over {group.over}</span>
                    <span className="over-divider-meta">
                      C{group.cycleNumber} · Inn {group.innings}
                    </span>
                  </span>
                  <span className="over-toggle-right">
                    <span className="over-summary-pill" aria-label={summaryLabel}>
                      {group.runs}r{group.wickets > 0 ? ` · ${group.wickets}w` : ''}
                    </span>
                    <svg
                      className="over-chevron"
                      width="16"
                      height="16"
                      viewBox="0 0 16 16"
                      fill="none"
                      aria-hidden="true"
                    >
                      <path
                        d="M4 6l4 4 4-4"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </span>
                </button>

                <div
                  id={panelId}
                  className={`over-collapse ${isOpen ? 'is-open' : ''}`}
                  role="region"
                  aria-label={`Cycle ${group.cycleNumber}, Innings ${group.innings}, Over ${group.over}`}
                >
                  <div className="over-collapse-inner">
                    <ul className="ball-list">
                      {group.balls.map((ball, idx) => {
                        const chip = chipInfo(ball);
                        const isFresh = feedHydrated && !seenLiveSeqs.has(ball.seq);
                        const isLatest = isLatestOver && idx === 0;

                        return (
                          <li
                            key={`${ball.matchId}-${ball.seq}`}
                            className={`ball-row ${isLatest ? 'ball-row-latest' : ''} ${isFresh ? 'ball-row-enter' : ''}`}
                          >
                            <span className="ball-code">{formatBallLabel(ball)}</span>
                            <span
                              className={`${chip.className} ${isFresh && chip.isBoundary ? 'chip-pop' : ''}`}
                              aria-label={`Delivery result ${chip.label}`}
                            >
                              {chip.label}
                            </span>
                            <div className="ball-body">
                              <div className="ball-text">{ball.commentary}</div>
                              <div className="ball-meta">
                                {isLatest && <span className="latest-pill">Latest</span>}
                                <span className="ball-snap">
                                  {ball.scoreSnapshot?.runs}/{ball.scoreSnapshot?.wickets} ({ball.scoreSnapshot?.overs})
                                </span>
                                <span className="ball-seq">#{ball.seq}</span>
                                <span className={`source-tag ${ball.commentarySource === 'ai' ? 'source-ai' : ''}`}>
                                  {ball.commentarySource === 'ai' ? 'AI' : 'Template'}
                                </span>
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
