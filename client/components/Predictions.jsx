import React, { useEffect, useState } from 'react';
import { apiRequest } from '../api.js';

const BUCKETS = ['0-5', '6-10', '11+'];

export default function Predictions({ match, user, predictions, loading, error, onSubmitted }) {
  const defaultNextOver = match ? Math.min(20, Math.floor((match.legalBalls || 0) / 6) + 2) : 2;
  const [over, setOver] = useState(defaultNextOver);
  const [bucket, setBucket] = useState('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null);

  useEffect(() => {
    setOver(defaultNextOver);
  }, [defaultNextOver]);

  const currentOver = match ? Math.floor((match.legalBalls || 0) / 6) + 1 : 1;
  const matchPaused = match && match.status !== 'live';
  const minOpenOver = Math.min(20, currentOver + 1);
  const noOversLeft = !match || currentOver >= 20;

  async function handleSubmit(e) {
    e.preventDefault();
    if (!user || !match) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      await apiRequest(`/api/matches/${match.id}/predictions`, {
        method: 'POST',
        body: { innings: match.innings, over: Number(over), bucket }
      });
      setFeedback({ type: 'ok', text: `Locked in "${bucket}" for Innings ${match.innings}, Over ${over}.` });
      if (onSubmitted) onSubmitted();
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || 'Could not save prediction.' });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="panel" aria-label="Over predictions">
      <div className="panel-header">
        <h2 className="panel-title">Over Predictions</h2>
        <span className="panel-meta">10 pts exact · 0 otherwise</span>
      </div>

      <div className="panel-body">
        {!user && (
          <div className="state-box">Sign in above to predict upcoming overs.</div>
        )}

        {user && matchPaused && (
          <div className="state-box pred-locked-box">
            <span className="lock-badge" aria-hidden="true">Locked</span>
            <span>Predictions are paused between innings or match cycles.</span>
          </div>
        )}

        {user && !matchPaused && noOversLeft && (
          <div className="state-box pred-locked-box">
            <span className="lock-badge" aria-hidden="true">Locked</span>
            <span>All 20 overs of this innings have started — waiting for the next innings.</span>
          </div>
        )}

        {user && !matchPaused && !noOversLeft && (
          <form className="pred-form" onSubmit={handleSubmit}>
            <div className="pred-row">
              <label className="field-label pred-over-field">
                <span>Target Over (Inn {match.innings})</span>
                <select
                  value={over}
                  onChange={(e) => setOver(Number(e.target.value))}
                >
                  {Array.from({ length: 20 - minOpenOver + 1 }, (_, i) => minOpenOver + i).map((num) => (
                    <option key={num} value={num}>
                      Over {num}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <fieldset className="bucket-group">
              <legend className="field-legend">Total runs in Over {over} (incl. extras)</legend>
              <div className="bucket-grid">
                {BUCKETS.map((b) => (
                  <button
                    key={b}
                    type="button"
                    aria-pressed={bucket === b}
                    className={`bucket-btn ${bucket === b ? 'selected' : ''}`}
                    onClick={() => setBucket(b)}
                  >
                    {b} runs
                  </button>
                ))}
              </div>
            </fieldset>

            {feedback && (
              <div
                className={feedback.type === 'ok' ? 'inline-ok' : 'inline-error'}
                role={feedback.type === 'ok' ? 'status' : 'alert'}
              >
                {feedback.text}
              </div>
            )}

            <button type="submit" className="btn-primary" disabled={submitting}>
              {submitting ? 'Submitting…' : `Predict ${bucket} for Over ${over}`}
            </button>
          </form>
        )}

        {user && (
          <div className="sub-section">
            <h3 className="sub-title">Your Picks</h3>
            {loading && (
              <div className="skeleton-stack" role="status">
                <span className="sr-only">Loading picks…</span>
                <div className="skeleton-bar skeleton-med" aria-hidden="true" />
                <div className="skeleton-bar skeleton-short" aria-hidden="true" />
              </div>
            )}
            {!loading && error && <div className="state-box state-error" role="alert">{error}</div>}
            {!loading && !error && predictions.length === 0 && (
              <div className="state-box">No predictions yet. Pick an upcoming over above.</div>
            )}
            {!loading && predictions.length > 0 && (
              <ul className="simple-list">
                {predictions.map((p) => (
                  <li key={p.id} className="simple-row">
                    <span>
                      <strong>C{p.cycleNumber} · Inn {p.innings} · Ov {p.over}</strong>
                      <span className="muted-inline"> · {p.bucket}</span>
                    </span>
                    <span className={`status-pill status-${p.status}`}>
                      {p.status === 'won'
                        ? `+${p.pointsAwarded} pts (${p.actualRuns})`
                        : p.status === 'lost'
                          ? `0 pts (${p.actualRuns})`
                          : p.status === 'void'
                            ? 'Void'
                            : 'Pending'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
