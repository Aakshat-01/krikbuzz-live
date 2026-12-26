import React, { useEffect, useRef } from 'react';

// Track first-load stagger and previous points outside render so tab switches don't replay stagger.
let lbAnimatedOnce = false;
const prevPointsByUser = new Map();

export default function Leaderboard({ rows, loading, error, onRetry, currentUserId }) {
  const prevSnapshotRef = useRef(prevPointsByUser);
  const shouldStagger = !lbAnimatedOnce && rows.length > 0;

  useEffect(() => {
    if (rows.length === 0) return;
    lbAnimatedOnce = true;
    for (const row of rows) {
      prevPointsByUser.set(row.userId, row.points);
    }
  }, [rows]);

  return (
    <section className="panel" aria-label="Leaderboard">
      <div className="panel-header">
        <h2 className="panel-title">Leaderboard</h2>
        <span className="panel-meta">Cumulative across cycles</span>
      </div>

      {loading && rows.length === 0 && (
        <div className="skeleton-stack" role="status">
          <span className="sr-only">Loading rankings…</span>
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton-bar" aria-hidden="true" />
          ))}
        </div>
      )}

      {!loading && error && rows.length === 0 && (
        <div className="state-box state-error" role="alert">
          <div>{error}</div>
          {onRetry && (
            <button type="button" className="btn-retry" onClick={onRetry}>
              Retry
            </button>
          )}
        </div>
      )}

      {!loading && !error && rows.length === 0 && (
        <div className="state-box">No predictions scored yet — be the first on the board.</div>
      )}

      {rows.length > 0 && (
        <div className="table-wrap">
          <table className="lb-table">
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Fan</th>
                <th scope="col" className="num">Correct</th>
                <th scope="col" className="num">Pts</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, idx) => {
                const isOwn = currentUserId !== undefined && row.userId === currentUserId;
                const prevPts = prevSnapshotRef.current.get(row.userId);
                const shouldPulse = isOwn && prevPts !== undefined && row.points > prevPts;
                const delayMs = shouldStagger ? Math.min(idx, 5) * 40 : 0;
                return (
                  <tr
                    key={row.userId}
                    className={`${shouldStagger ? 'lb-row-enter' : ''} ${isOwn ? 'lb-row-own' : ''} ${shouldPulse ? 'lb-row-pulse' : ''}`}
                    style={shouldStagger ? { animationDelay: `${delayMs}ms` } : undefined}
                  >
                    <td>{idx + 1}</td>
                    <td>{row.name}</td>
                    <td className="num">{row.correctPicks}/{row.settledPicks}</td>
                    <td className="num"><strong>{row.points}</strong></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
