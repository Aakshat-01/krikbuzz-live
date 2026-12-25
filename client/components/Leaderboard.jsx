import React from 'react';

export default function Leaderboard({ rows, loading, error, onRetry }) {
  return (
    <section className="panel" aria-label="Leaderboard">
      <div className="panel-header">
        <h2 className="panel-title">Leaderboard</h2>
        <span className="panel-meta">Cumulative across cycles</span>
      </div>

      {loading && rows.length === 0 && (
        <div className="state-box" role="status">Loading rankings…</div>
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
              {rows.map((row, idx) => (
                <tr key={row.userId}>
                  <td>{idx + 1}</td>
                  <td>{row.name}</td>
                  <td className="num">{row.correctPicks}/{row.settledPicks}</td>
                  <td className="num"><strong>{row.points}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
