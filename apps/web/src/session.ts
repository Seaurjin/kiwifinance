/**
 * The web app's session.
 *
 * Two modes, decided by configuration rather than by a flag someone can flip
 * by accident:
 *
 *   **Supabase configured** — a real sign-in. The store holds the session,
 *   refreshes it before it expires, and survives a reload through
 *   localStorage.
 *
 *   **Not configured** — the development token the API accepts when there is
 *   no Supabase project. That is what keeps `pnpm dev` a two-command demo
 *   with nothing to sign up for.
 */

import { SessionStore, createAuthApi, type AuthApi, type Session } from '@kiwi/auth';

const url = import.meta.env['VITE_SUPABASE_URL'] as string | undefined;
const anonKey = import.meta.env['VITE_SUPABASE_ANON_KEY'] as string | undefined;

/** True when there is a real project to sign in to. */
export const signInConfigured = Boolean(url) && Boolean(anonKey);

const storage = {
  read: () => {
    try {
      return window.localStorage.getItem('kiwi.session');
    } catch {
      // Private browsing, or storage denied. A session that cannot be stored
      // is a session that lasts until the tab closes, not an error.
      return null;
    }
  },
  write: (value: string | null) => {
    try {
      if (value === null) window.localStorage.removeItem('kiwi.session');
      else window.localStorage.setItem('kiwi.session', value);
    } catch {
      /* as above */
    }
  },
};

export const authApi: AuthApi | null = signInConfigured
  ? createAuthApi({ url: url!, anonKey: anonKey! })
  : null;

export const sessionStore: SessionStore | null =
  authApi === null ? null : new SessionStore({ api: authApi, storage });

/**
 * What the API client carries. A function, not a string: the session
 * refreshes, and a client that captured the token once would keep sending the
 * expired one.
 */
export async function currentToken(): Promise<string | null> {
  if (sessionStore === null) {
    return (import.meta.env['VITE_API_TOKEN'] as string | undefined) ?? 'local:demo';
  }
  return sessionStore.accessToken();
}

/**
 * Signing in from the link in the email.
 *
 * Supabase's default email carries a link, not a code, until the project has
 * its own SMTP — the templates are locked without it. The link points at the
 * project's Site URL, which is not necessarily this site, so the reliable path
 * is to take the link itself: it holds a hashed one-time token that `/verify`
 * exchanges for a session. A link that has already redirected, leaving
 * `access_token` in the URL hash, is accepted too.
 */

interface VerifyPayload {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user?: { id?: string; email?: string | null };
  error_description?: string;
  msg?: string;
  error?: string;
}

/**
 * The `sub` and `email` claims, read without verifying the signature.
 *
 * That is safe here and nowhere else: these two values decide what this
 * browser displays, not what it is allowed to read. Every request carries the
 * token to the API, which verifies it against Supabase's key before answering
 * — so a forged token read here buys an attacker a name on their own screen
 * and nothing else. It is only a fallback for a /verify response that did not
 * include `user`.
 */
function claimsOf(accessToken: string): { sub?: string; email?: string } {
  try {
    const part = accessToken.split('.')[1] ?? '';
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes)) as { sub?: string; email?: string };
  } catch {
    // A malformed token is not an error to show anyone: the request that
    // carries it will fail on its own, with a message that means something.
    return {};
  }
}

function sessionFromTokens(payload: VerifyPayload): Session {
  const access = payload.access_token;
  const refresh = payload.refresh_token;
  if (access === undefined || refresh === undefined) throw new Error('Sign-in returned no session.');
  const claims = claimsOf(access);
  const userId = payload.user?.id ?? claims.sub;
  if (userId === undefined) throw new Error('Sign-in returned no user.');
  return {
    accessToken: access,
    refreshToken: refresh,
    expiresAt: Date.now() + (payload.expires_in ?? 3600) * 1000,
    userId,
    email: payload.user?.email ?? claims.email ?? null,
  };
}

function tokensFromHash(hash: string): VerifyPayload | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const access = params.get('access_token');
  const refresh = params.get('refresh_token');
  if (access === null || refresh === null) return null;
  const expires = Number(params.get('expires_in') ?? '3600');
  return {
    access_token: access,
    refresh_token: refresh,
    expires_in: Number.isFinite(expires) ? expires : 3600,
  };
}

/** Exchanges a pasted email link (or an already-redirected URL) for a session. */
export async function sessionFromEmailLink(link: string): Promise<Session> {
  let parsed: URL;
  try {
    parsed = new URL(link.trim());
  } catch {
    throw new Error('That does not look like a link. Copy the whole link from the email.');
  }

  const fromHash = tokensFromHash(parsed.hash);
  if (fromHash !== null) return sessionFromTokens(fromHash);

  const tokenHash = parsed.searchParams.get('token_hash') ?? parsed.searchParams.get('token');
  const type = parsed.searchParams.get('type') ?? 'magiclink';
  if (tokenHash === null || url === undefined || anonKey === undefined) {
    throw new Error('That link has no sign-in token in it. Copy the whole link from the email.');
  }

  const response = await fetch(`${url.replace(/\/+$/, '')}/auth/v1/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: anonKey },
    body: JSON.stringify({ type, token_hash: tokenHash }),
  });
  const payload = (await response.json().catch(() => ({}))) as VerifyPayload;
  if (!response.ok) {
    throw new Error(
      payload.error_description ??
        payload.msg ??
        payload.error ??
        'That link has expired or was already used. Ask for a new email.',
    );
  }
  return sessionFromTokens(payload);
}

/**
 * If this page was opened by the email link, sign in from its hash and tidy
 * the URL.
 *
 * `replaceState` is not cosmetic: it keeps the access token out of the
 * history entry, and out of the Referer header of anything the page loads
 * next.
 *
 * Worth knowing: anything that can put a hash on this URL can sign this
 * browser into *its* account, not the other way round. That is the shape of
 * Supabase's own implicit flow and it leaks nothing of the person's data —
 * but it is why nothing here treats a hash as proof of who is asking.
 */
export function adoptSessionFromLocation(): boolean {
  if (sessionStore === null || typeof window === 'undefined') return false;
  const tokens = tokensFromHash(window.location.hash);
  if (tokens === null) return false;
  try {
    sessionStore.adopt(sessionFromTokens(tokens));
  } catch {
    return false;
  }
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  return true;
}
