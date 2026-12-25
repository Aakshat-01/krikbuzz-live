import React from 'react';

function chipInfo(ball) {
  if (ball.isWicket) return { label: 'W', className: 'ball-chip chip-wicket' };
  if (ball.extrasType === 'wide') return { label: 'Wd', className: 'ball-chip chip-extra' };
  if (ball.extrasType === 'no-ball') return { label: 'Nb', className: 'ball-chip chip-extra' };
  if (ball.runsOffBat === 6) return { label: '6', className: 'ball-chip chip-six' };
  if (ball.runsOffBat === 4) return { label: '4', className: 'ball-chip chip-four' };
  return { label: String(ball.runsOffBat), className: 'ball-chip' };
}

function formatBallLabel(ball) {
  if (ball.isLegal) return `${ball.over - 1}.${ball.ball}`;
  return `${ball.over - 1}.${ball.ball}+`;
}

export default function BallFeed({ balls, loading, error, onRetry }) {
  return (
    <section className="panel" aria-label="Ball-by-ball commentary">
      <div className="panel-header">
        <h2 className="panel-title">Ball-by-Ball</h2>
        <span className="panel-meta">{balls.length} balls</span>
      </div>

      {loading && balls.length === 0 && (
        <div className="state-box" role="status">Loading live feed…</div>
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

            return (
              <React.Fragment key={`${ball.matchId}-${ball.seq}`}>
                {showOverHeader && (
                  <li className="over-divider">
                    Cycle {ball.cycleNumber} · Innings {ball.innings} · Over {ball.over}
                  </li>
                )}
                <li className="ball-row">
                  <span className="ball-code">{formatBallLabel(ball)}</span>
                  <span className={chip.className} aria-label={`Delivery result ${chip.label}`}>
                    {chip.label}
                  </span>
                  <div className="ball-body">
                    <div className="ball-text">{ball.commentary}</div>
                    <div className="ball-meta">
                      <span>
                        {ball.scoreSnapshot?.runs}/{ball.scoreSnapshot?.wickets} ({ball.scoreSnapshot?.overs} ov)
                      </span>
                      <span>seq #{ball.seq}</span>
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
