import React, { useState } from 'react';
import { apiRequest } from '../api.js';

export default function Chat({ matchId, user, messages, loading, error, onRetry }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState('');

  async function handleSend(e) {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || !user) return;
    setSending(true);
    setFeedback('');
    try {
      await apiRequest(`/api/matches/${matchId}/chat`, {
        method: 'POST',
        body: { text: trimmed }
      });
      setText('');
    } catch (err) {
      setFeedback(err.message || 'Could not send message.');
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="panel" aria-label="Fan chat">
      <div className="panel-header">
        <h2 className="panel-title">Fan Chat</h2>
        <span className="panel-meta">Max 5 msgs / 10s · Moderated</span>
      </div>

      <div className="chat-stream" role="log" aria-live="polite">
        {loading && messages.length === 0 && (
          <div className="state-box" role="status">Loading chat…</div>
        )}
        {!loading && error && messages.length === 0 && (
          <div className="state-box state-error" role="alert">
            <div>{error}</div>
            {onRetry && (
              <button type="button" className="btn-retry" onClick={onRetry}>
                Retry
              </button>
            )}
          </div>
        )}
        {!loading && !error && messages.length === 0 && (
          <div className="state-box">Quiet in the stands — say hello!</div>
        )}
        {messages.map((m) => (
          <div key={m.id} className="chat-msg">
            <div className="chat-msg-head">
              <strong>{m.userName}</strong>
              <span className="chat-time">
                {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>
            <div className="chat-text">{m.text}</div>
          </div>
        ))}
      </div>

      <div className="chat-composer">
        {!user ? (
          <div className="muted-note">Sign in above to send chat messages.</div>
        ) : (
          <form className="chat-form" onSubmit={handleSend}>
            <label htmlFor="chat-input" className="sr-only">Chat message</label>
            <input
              id="chat-input"
              type="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={500}
              placeholder="React to the match…"
              disabled={sending}
            />
            <button type="submit" className="btn-primary btn-send" disabled={sending || !text.trim()}>
              {sending ? '…' : 'Send'}
            </button>
          </form>
        )}
        {feedback && (
          <div className="inline-error chat-feedback" role="alert">{feedback}</div>
        )}
      </div>
    </section>
  );
}
