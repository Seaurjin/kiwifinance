/**
 * The iOS app's session.
 *
 * The same two modes as the web, decided by configuration rather than a flag:
 * with a Supabase project configured there is a real sign-in, and without one
 * the app carries the development token the API accepts when there is no
 * project — which is what keeps `pnpm dev:ios` a demo you can open with
 * nothing set up.
 *
 * Two differences from the web, both forced by the platform:
 *
 *   **Keychain, not localStorage.** A refresh token is a long-lived credential
 *   and this is a finance app; on a device there is somewhere better than a
 *   file to keep it, so it goes in the Keychain through expo-secure-store.
 *
 *   **Apple, not only email.** App Store Review 4.8 requires Sign in with
 *   Apple in any app that offers another third-party sign-in. More to the
 *   point, it is one tap on the device the app is already on.
 */

import { SessionStore, createAuthApi, type AuthApi, type SessionStorage } from '@kiwi/auth';
import * as SecureStore from 'expo-secure-store';

const url = process.env['EXPO_PUBLIC_SUPABASE_URL'];
const anonKey = process.env['EXPO_PUBLIC_SUPABASE_ANON_KEY'];

/** True when there is a real project to sign in to. */
export const signInConfigured = Boolean(url) && Boolean(anonKey);

/** The development token the API accepts when no Supabase project is set. */
export const DEV_TOKEN = process.env['EXPO_PUBLIC_API_TOKEN'] ?? 'local:demo';

/**
 * A release build with no project configured is broken, and says so.
 *
 * This is the TestFlight failure worth spending code on. Without the Supabase
 * variables the app falls back to `local:demo`, which a production API refuses
 * by design — so every request returns 401 and the tester sees an app that
 * loads nothing, with no hint that the *build* was wrong rather than the
 * server. The build env is set in eas.json, hours before anyone finds out.
 *
 * So: in a release build, no project means a sentence that names the two
 * missing variables, rather than a quiet fallback to a token that cannot work.
 */
export const misconfigured: string | null =
  !__DEV__ && !signInConfigured
    ? 'This build has no sign-in configured: EXPO_PUBLIC_SUPABASE_URL and ' +
      'EXPO_PUBLIC_SUPABASE_ANON_KEY were not set when it was built. ' +
      'Set them in eas.json and build again.'
    : null;

const KEY = 'kiwi.session';

/**
 * The Keychain, through a synchronous interface.
 *
 * `SessionStore` reads its stored session in its constructor, so this has to
 * be synchronous — expo-secure-store's `getItem`/`setItem` are. There is no
 * synchronous delete, so signing out writes an empty string and an empty
 * string reads back as no session.
 */
const storage: SessionStorage = {
  read: () => {
    try {
      const stored = SecureStore.getItem(KEY);
      return stored === null || stored === '' ? null : stored;
    } catch {
      // The Keychain can refuse — a locked device, a restored backup from
      // another phone. A session that cannot be read is a signed-out user,
      // not a crash on launch.
      return null;
    }
  },
  write: (value) => {
    try {
      SecureStore.setItem(KEY, value ?? '');
    } catch {
      /* as above: the session then lasts until the app is killed */
    }
  },
};

export const authApi: AuthApi | null = signInConfigured
  ? createAuthApi({ url: url!, anonKey: anonKey! })
  : null;

export const sessionStore: SessionStore | null =
  authApi === null ? null : new SessionStore({ api: authApi, storage });

/**
 * What the API client carries.
 *
 * A function, not a string: the session refreshes, and a client that captured
 * the token once would go on sending the expired one.
 */
export async function currentToken(): Promise<string | null> {
  if (misconfigured !== null) throw new Error(misconfigured);
  if (sessionStore === null) return DEV_TOKEN;
  return sessionStore.accessToken();
}
