import React, { useState } from 'react';
import { apiRequest } from '../api.js';

const STARTERS = [
  'What is the current score and overs?',
  'Who is the top scorer so far?',
  'Who won the 2011 World Cup?'
];

export default function AskMatch({ matchId }) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [history, setHistory] = useState([]);

  async function submitQuestion(text) {
    const trimmed = text.trim();
    if (!trimmed) return;
    setLoading(true);
    setError('');
    try {
      const data = await apiRequest(`/api/matches/${matchId}/ask`, {
        method: 'POST',
        body: { question: trimmed }
      });
      setHistory((prev) => [{ q: trimmed, a: data.answer, ts: Date.now() }, ...prev].slice(0, 10));
      setQuestion('');
    } catch (err) {
      setError(err.message || 'Could not ask the match right now.');
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    submitQuestion(question);
  }

  return (
    <section className="panel" aria-label="Ask the match">
      <div className="panel-header">
        <h2 className="panel-title">Ask the Match</h2>
        <span className="panel-meta">Grounded in live DB data</span>
      </div>

      <div className="panel-body">
        <form className="ask-form" onSubmit={handleSubmit}>
          <label htmlFor="ask-input" className="field-label">
            <span>Ask about score, recent balls, batters, bowlers, or predictions</span>
            <input
              id="ask-input"
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              maxLength={300}
              placeholder="e.g., Who is the top scorer?"
              disabled={loading}
            />
          </label>
          <button type="submit" className="btn-primary" disabled={loading || !question.trim()}>
            {loading ? 'Checking match data…' : 'Ask'}
          </button>
        </form>

        <div className="starter-row" aria-label="Quick sample questions">
          {STARTERS.map((s) => (
            <button
              key={s}
              type="button"
              className="starter-chip"
              disabled={loading}
              onClick={() => submitQuestion(s)}
            >
              {s}
            </button>
          ))}
        </div>

        {error && (
          <div className="inline-error" role="alert">{error}</div>
        )}

        <div className="sub-section">
          <h3 className="sub-title">Answers</h3>
          {history.length === 0 && (
            <div className="state-box">Ask a question above. Out-of-context stats are never invented.</div>
          )}
          {history.map((item) => (
            <article key={item.ts} className="qa-card">
              <div className="qa-q">{item.q}</div>
              <div className="qa-a">{item.a}</div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
