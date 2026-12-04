'use client';

/**
 * Sign-in screen for the Farm. One password, set in Vercel as FARM_PASSWORD.
 *
 * Path: src/app/login/page.js
 */

import { useState } from 'react';

export default function LoginPage() {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Sign in failed.');
      window.location.href = '/';
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24 }}>
      <form
        onSubmit={submit}
        style={{
          width: '100%', maxWidth: 360, background: 'var(--s1)', border: '1px solid var(--bd-light)',
          borderRadius: 'var(--radius)', boxShadow: 'var(--shadow)', padding: 28, display: 'grid', gap: 16,
        }}
      >
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 650 }}>Social Media Farm</h1>
          <p style={{ color: 'var(--tx-muted)', marginTop: 4 }}>Sign in to manage posts.</p>
        </div>

        <label style={{ display: 'grid', gap: 6 }}>
          <span style={{ fontSize: 12, color: 'var(--tx-muted)' }}>Password</span>
          <input
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={e => setPassword(e.target.value)}
            style={{
              background: 'var(--s2)', border: '1px solid var(--bd-light)', borderRadius: 'var(--radius-sm)',
              color: 'var(--tx)', padding: '10px 12px', fontSize: 14, outline: 'none', fontFamily: 'inherit',
            }}
          />
        </label>

        {error && (
          <p style={{ color: 'var(--red)', background: 'var(--red-dim)', borderRadius: 'var(--radius-sm)', padding: '8px 10px', fontSize: 13 }}>
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy || !password}
          style={{
            background: 'var(--cyan)', color: '#04121A', border: 0, borderRadius: 'var(--radius-sm)',
            padding: '10px 12px', fontWeight: 650, fontSize: 14, cursor: busy ? 'wait' : 'pointer',
            opacity: busy || !password ? 0.6 : 1, fontFamily: 'inherit',
          }}
        >
          {busy ? 'Signing In' : 'Sign In'}
        </button>
      </form>
    </main>
  );
}
