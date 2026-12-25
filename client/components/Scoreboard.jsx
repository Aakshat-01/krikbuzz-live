import React from 'react';

const STATUS_LABELS = {
  live: 'Live',
  innings_break: 'Innings Break',
  completed: 'Match Result'
};

export default function Scoreboard({ match }) {
  if (!match) return null;

  const statusLabel = STATUS_LABELS[match.status] || match.status;
  const needRuns =
    match.innings === 2 && match.targetRuns !== null
      ? Math.max(0, match.targetRuns - match.runs)
      : null;

  return (
    <section className="scoreboard" aria-label="Live scoreboard">
      <div className="sb-top">
        <span className="sb-teams">
          {match.teamA} vs {match.teamB} · Cycle {match.cycleNumber}
        </span>
        <span className="sb-badge">{statusLabel}</span>
      </div>

      <div className="sb-main" aria-live="polite" aria-atomic="true">
        <div>
          <span className="sb-score">
            {match.battingTeam} {match.runs}/{match.wickets}
          </span>
          <span className="sb-overs">({match.overs} ov)</span>
        </div>
        {match.innings === 2 && match.targetRuns !== null && match.status === 'live' && (
          <span className="sb-target">
            Target {match.targetRuns} · Need {needRuns}
          </span>
        )}
      </div>

      <div className="sb-players">
        <span>
          Bat: <strong>{match.currentStriker || '—'}</strong>*
          {match.currentNonStriker ? `, ${match.currentNonStriker}` : ''}
        </span>
        <span>
          Bowl: <strong>{match.currentBowler || '—'}</strong>
        </span>
      </div>

      {match.resultText && (
        <div className="sb-result" role="status">
          {match.resultText}
        </div>
      )}
    </section>
  );
}
