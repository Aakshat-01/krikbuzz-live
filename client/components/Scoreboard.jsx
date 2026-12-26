import React, { useEffect, useRef, useState } from 'react';

const STATUS_LABELS = {
  live: 'LIVE',
  innings_break: 'INNINGS BREAK',
  completed: 'FINAL RESULT'
};

function parseBallsFromOvers(oversStr, fallbackLegalBalls) {
  if (typeof oversStr === 'string' && /^\d+\.\d+$/.test(oversStr)) {
    const [ov, b] = oversStr.split('.').map(Number);
    return ov * 6 + b;
  }
  return Number.isFinite(fallbackLegalBalls) ? fallbackLegalBalls : 0;
}

function miniChip(ball) {
  if (ball.isWicket) return { label: 'W', cls: 'mini-chip mini-wicket' };
  if (ball.extrasType === 'wide') return { label: 'Wd', cls: 'mini-chip mini-extra' };
  if (ball.extrasType === 'no-ball') return { label: 'Nb', cls: 'mini-chip mini-extra' };
  if (ball.runsOffBat === 6) return { label: '6', cls: 'mini-chip mini-six' };
  if (ball.runsOffBat === 4) return { label: '4', cls: 'mini-chip mini-four' };
  if (ball.runsOffBat === 0) return { label: '•', cls: 'mini-chip mini-dot' };
  return { label: String(ball.runsOffBat), cls: 'mini-chip mini-run' };
}

export default function Scoreboard({ match, recentBalls = [] }) {
  const prevScoreRef = useRef(null);
  const prevWicketsRef = useRef(null);
  const prevSeqRef = useRef(null);
  const [scorePulsing, setScorePulsing] = useState(false);
  const [eventFlash, setEventFlash] = useState(''); // 'wicket' | 'four' | 'six' | ''

  const newestBall = recentBalls.length > 0 ? recentBalls[0] : null;

  useEffect(() => {
    if (!match) return;
    let rafScore = null;
    let rafEvent = null;

    if (prevScoreRef.current !== null && prevScoreRef.current !== match.runs) {
      setScorePulsing(false);
      rafScore = requestAnimationFrame(() => setScorePulsing(true));
    }

    if (prevWicketsRef.current !== null && match.wickets > prevWicketsRef.current) {
      setEventFlash('');
      rafEvent = requestAnimationFrame(() => setEventFlash('wicket'));
    } else if (
      newestBall &&
      prevSeqRef.current !== null &&
      newestBall.seq > prevSeqRef.current &&
      (newestBall.runsOffBat === 6 || newestBall.runsOffBat === 4)
    ) {
      const kind = newestBall.runsOffBat === 6 ? 'six' : 'four';
      setEventFlash('');
      rafEvent = requestAnimationFrame(() => setEventFlash(kind));
    }

    prevScoreRef.current = match.runs;
    prevWicketsRef.current = match.wickets;
    if (newestBall) prevSeqRef.current = newestBall.seq;

    return () => {
      if (rafScore !== null) cancelAnimationFrame(rafScore);
      if (rafEvent !== null) cancelAnimationFrame(rafEvent);
    };
  }, [match?.runs, match?.wickets, match?.cycleNumber, match?.innings, newestBall?.seq]);

  if (!match) return null;

  const statusLabel = STATUS_LABELS[match.status] || String(match.status).toUpperCase();
  const isLive = match.status === 'live';
  const totalBalls = parseBallsFromOvers(match.overs, match.legalBalls);
  const progressRatio = Math.min(1, Math.max(0, totalBalls / 120));
  const crr = totalBalls > 0 ? ((match.runs / totalBalls) * 6).toFixed(2) : '0.00';

  const isChasing = match.innings === 2 && match.targetRuns !== null && isLive;
  const needRuns = isChasing ? Math.max(0, match.targetRuns - match.runs) : null;
  const ballsLeft = isChasing ? Math.max(0, 120 - totalBalls) : Math.max(0, 120 - totalBalls);
  const rrr =
    isChasing && ballsLeft > 0 ? ((needRuns / ballsLeft) * 6).toFixed(2) : isChasing ? '—' : null;

  // Last 6 balls oldest -> newest for broadcast ribbon.
  const ribbonBalls = recentBalls.slice(0, 6).reverse();

  return (
    <section className="sb-tower mount-enter" aria-label="Live scoreboard">
      {/* Separate overlay ring so the aria-live region never remounts on wickets or boundaries. */}
      <span
        className={`sb-flash-ring ${eventFlash ? `flash-${eventFlash}` : ''}`}
        aria-hidden="true"
        onAnimationEnd={() => setEventFlash('')}
      />

      <div className="sb-tower-head">
        <div className="sb-matchup">
          <span className="sb-team-tag">{match.teamA}</span>
          <span className="sb-vs">vs</span>
          <span className="sb-team-tag">{match.teamB}</span>
        </div>
        <div className="sb-head-right">
          <span className="sb-cycle-chip">Cycle {match.cycleNumber} · Inn {match.innings}</span>
          <span className={`sb-live-badge ${isLive ? 'is-live' : ''}`}>
            {isLive && <span className="live-pulse-dot" aria-hidden="true" />}
            {statusLabel}
          </span>
        </div>
      </div>

      <div className="sb-body">
        <div className="sb-score-block" aria-live="polite" aria-atomic="true">
          <div className="sb-batting-name">{match.battingTeam}</div>
          <div className="sb-score-row">
            <span
              className={`sb-score-big ${scorePulsing ? 'score-pulse' : ''}`}
              onAnimationEnd={() => setScorePulsing(false)}
            >
              {match.runs}/{match.wickets}
            </span>
            <span className="sb-overs-big">{match.overs} <span className="sb-ov-unit">ov</span></span>
          </div>
          {isChasing && (
            <div className="sb-chase-callout">
              Need <strong>{needRuns}</strong> off <strong>{ballsLeft}</strong> ball{ballsLeft === 1 ? '' : 's'}
            </div>
          )}
        </div>

        <div className="sb-stats-grid">
          <div className="sb-stat-tile">
            <span className="sb-stat-k">CRR</span>
            <span className="sb-stat-v">{crr}</span>
          </div>
          {isChasing ? (
            <>
              <div className="sb-stat-tile">
                <span className="sb-stat-k">Target</span>
                <span className="sb-stat-v">{match.targetRuns}</span>
              </div>
              <div className="sb-stat-tile sb-stat-accent">
                <span className="sb-stat-k">RRR</span>
                <span className="sb-stat-v">{rrr}</span>
              </div>
            </>
          ) : (
            <>
              <div className="sb-stat-tile">
                <span className="sb-stat-k">Balls Left</span>
                <span className="sb-stat-v">{ballsLeft}</span>
              </div>
              <div className="sb-stat-tile">
                <span className="sb-stat-k">Format</span>
                <span className="sb-stat-v">T20</span>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="sb-footer">
        <div className="sb-match-actors">
          <span className="sb-actor">
            <span className="sb-actor-role">BAT</span>
            <strong>{match.currentStriker || '—'}</strong>*
            {match.currentNonStriker ? `, ${match.currentNonStriker}` : ''}
          </span>
          <span className="sb-actor">
            <span className="sb-actor-role">BOWL</span>
            <strong>{match.currentBowler || '—'}</strong>
          </span>
        </div>

        {ribbonBalls.length > 0 && (
          <div className="sb-ribbon" aria-label="Last 6 deliveries">
            <span className="sb-ribbon-lbl">Last 6</span>
            <div className="sb-ribbon-chips">
              {ribbonBalls.map((b, idx) => {
                const mc = miniChip(b);
                const isNewest = idx === ribbonBalls.length - 1;
                const shouldPop = isNewest && prevSeqRef.current !== null && b.seq >= prevSeqRef.current;
                return (
                  <span
                    key={`rb-${b.seq}`}
                    className={`${mc.cls} ${shouldPop ? 'mini-pop' : ''}`}
                    title={`seq #${b.seq}`}
                  >
                    {mc.label}
                  </span>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {match.resultText && (
        <div className="sb-result-banner" role="status">
          {match.resultText}
        </div>
      )}

      {/* GPU-only overs progress bar */}
      <div className="sb-progress-track" aria-hidden="true">
        <div
          className="sb-progress-fill"
          style={{ transform: `scaleX(${progressRatio})` }}
        />
      </div>
    </section>
  );
}
