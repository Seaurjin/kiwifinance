/**
 * Signing in.
 *
 * A six-digit code rather than a password: nothing to store, nothing to
 * leak, and no reset flow to build.
 *
 * The same email carries a link, and until the Supabase project has its own
 * SMTP it carries *only* a link — the templates that would add a code are
 * locked without it. So this screen takes either: the code when there is one,
 * or the link pasted in, which also covers the link opening in a browser the
 * person is not signed in to.
 *
 * This screen only appears when a Supabase project is configured. Without one
 * the app runs on a development token and never shows it, which is what keeps
 * the local demo a two-command affair.
 */

import { BRAND } from '@kiwi/brand';
import type { AuthApi, SessionStore } from '@kiwi/auth';
import { useState } from 'react';
import { sessionFromEmailLink } from '../session.ts';

export function SignIn({
  api,
  store,
  onSignedIn,
}: {
  api: AuthApi;
  store: SessionStore;
  onSignedIn: () => void;
}) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [link, setLink] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app">
      <header className="masthead">
        <div className="eyebrow">{BRAND.name}</div>
        <h1>{sent ? 'Check your email' : 'Sign in'}</h1>
        <p className="sub">
          {sent
            ? `We emailed ${email}. Enter the code, or paste the sign-in link from the email.`
            : BRAND.tagline}
        </p>
      </header>

      <section>
        {!sent ? (
          <form
            className="capture"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                await api.sendMagicLink(email.trim());
                setSent(true);
              });
            }}
          >
            <input
              type="email"
              required
              value={email}
              placeholder="you@example.com"
              aria-label="Email address"
              onChange={(event) => setEmail(event.target.value)}
            />
            <button type="submit" disabled={busy || email.trim() === ''}>
              {busy ? 'Sending…' : 'Email me a code'}
            </button>
          </form>
        ) : (
          <form
            className="capture"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                store.adopt(await api.verifyEmailCode(email.trim(), code.trim()));
                onSignedIn();
              });
            }}
          >
            <input
              inputMode="numeric"
              required
              value={code}
              placeholder="123456"
              aria-label="Six-digit code"
              onChange={(event) => setCode(event.target.value)}
            />
            <button type="submit" disabled={busy || code.trim().length < 6}>
              {busy ? 'Checking…' : 'Sign in'}
            </button>
            <button type="button" className="quiet" onClick={() => setSent(false)}>
              Use another address
            </button>
          </form>
        )}

        {/*
          Supabase's default email sends a link rather than a code until the
          project has its own SMTP, and that link opens the project's Site URL
          — which need not be this site. Pasting it works regardless of which
          browser or which domain it was going to open in.
        */}
        {sent && (
          <form
            className="capture"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                store.adopt(await sessionFromEmailLink(link));
                onSignedIn();
              });
            }}
          >
            <input
              type="url"
              value={link}
              placeholder="Paste the link from the email"
              aria-label="Sign-in link from the email"
              onChange={(event) => setLink(event.target.value)}
            />
            <button type="submit" disabled={busy || link.trim() === ''}>
              {busy ? 'Checking…' : 'Sign in with link'}
            </button>
          </form>
        )}

        {error !== null && <p className="note error">{error}</p>}

        <p className="hint">
          No password. Your ledger is yours: {BRAND.shortName} can export all of it at any time, and
          an AI you connect reads only what you allow.
        </p>
      </section>
    </div>
  );
}
