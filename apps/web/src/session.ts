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

import { SessionStore, createAuthApi, type AuthApi } from '@kiwi/auth';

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
