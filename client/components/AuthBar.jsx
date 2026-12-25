import React, { useState } from 'react';
import { apiRequest } from '../api.js';

export default function AuthBar({ user, onAuth, onLogout }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const path = mode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
      const payload = mode === 'signup' ? { email, password, name } : { email, password };
      const data = await apiRequest(path, { method: 'POST', body: payload });
      onAuth(data.token, data.user);
      setOpen(false);
      setEmail('');
      setPassword('');
      setName('');
    } catch (err) {
      setError(err.message || 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  }

  if (user) {
    return (
      <div className="auth-strip">
        <span className="auth-user">
          Signed in as <strong>{user.name}</strong>
          <span className="role-badge">{user.role}</span>
        </span>
        <button type="button" className="btn-link" onClick={onLogout}>
          Sign out
        </button>
      </div>
    );
  }

  return (
    <div className="auth-wrap">
      <div className="auth-strip">
        <span className="auth-hint">Sign in to predict overs &amp; join fan chat</span>
        <button
          type="button"
          className="btn-secondary"
          aria-expanded={open}
          onClick={() => {
            setOpen((v) => !v);
            setError('');
          }}
        >
          {open ? 'Close' : 'Sign in'}
        </button>
      </div>

      {open && (
        <form className="auth-form" onSubmit={handleSubmit}>
          <div className="auth-tabs" role="tablist" aria-label="Account mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              className={`mini-tab ${mode === 'login' ? 'active' : ''}`}
              onClick={() => { setMode('login'); setError(''); }}
            >
              Log in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signup'}
              className={`mini-tab ${mode === 'signup' ? 'active' : ''}`}
              onClick={() => { setMode('signup'); setError(''); }}
            >
              Sign up
            </button>
          </div>

          {mode === 'signup' && (
            <label className="field-label">
              <span>Name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={80}
                autoComplete="name"
              />
            </label>
          )}

          <label className="field-label">
            <span>Email</span>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoComplete="email"
            />
          </label>

          <label className="field-label">
            <span>Password</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={6}
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
            />
          </label>

          {error && (
            <div className="inline-error" role="alert">{error}</div>
          )}

          <button type="submit" className="btn-primary" disabled={submitting}>
            {submitting ? 'Please wait…' : mode === 'signup' ? 'Create fan account' : 'Log in'}
          </button>
        </form>
      )}
    </div>
  );
}
