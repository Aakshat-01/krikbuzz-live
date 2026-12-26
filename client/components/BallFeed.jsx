import React, { useEffect } from 'react';

// Track seen seqs outside component lifecycle so tab switches never re-animate old balls.
const seenLiveSeqs = new Set();
let feedHydrated = false;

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

export default function BallFeed({ balls, loading, error, onRetry }) {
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

      {balls.length > 0 && (
        <ul className="ball-list">
          {balls.map((ball, idx) => {
            const prev = idx > 0 ? balls[idx - 1] : null;
            const showOverHeader =
              !prev || prev.over !== ball.over || prev.innings !== ball.innings || prev.cycleNumber !== ball.cycleNumber;
            const chip = chipInfo(ball);
            const isFresh = feedHydrated && !seenLiveSeqs.has(ball.seq);
            const isLatest = idx === 0;

            return (
              <React.Fragment key={`${ball.matchId}-${ball.seq}`}>
                {showOverHeader && (
                  <li className="over-divider">
                    <span>Over {ball.over}</span>
                    <span className="over-divider-meta">
                      Cycle {ball.cycleNumber} · Innings {ball.innings}
                    </span>
                  </li>
                )}
                <li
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
              </React.Fragment>
            );
          })}
        </ul>
      )}
    </section>
  );
}
