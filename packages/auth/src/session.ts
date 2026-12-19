/**
 * Signing in, over Supabase Auth's REST API.
 *
 * No SDK. Supabase's auth endpoints are plain HTTP, and calling them directly
 * keeps this package free of a dependency that both clients would have to
 * carry — and, more usefully, keeps it testable with a stub `fetch` instead of
 * a live project.
 *
 * Two ways in, both of which end in the same place — a session whose access
 * token is what every request to the API and the MCP server carries:
 *
 *   **Magic link** — an email with a six-digit code and a link. No password to
 *   store, lose or leak.
 *
 *   **Sign in with Apple** — the native sheet returns an identity token, which
 *   is exchanged here. Apple requires this on iOS for any app offering a
 *   third-party sign-in, so it is not optional for the App Store.
 */

import { AuthError } from './types.ts';

export interface Session {
  readonly accessToken: string;
  readonly refreshToken: string;
  /** Epoch milliseconds. Absolute, so a clock skew shows up as a failure. */
  readonly expiresAt: number;
  readonly userId: string;
  readonly email: string | null;
}

export interface AuthApiConfig {
  /** `https://<project>.supabase.co` */
  readonly url: string;
  /** The publishable anon key. Safe in a client; it grants nothing by itself. */
  readonly anonKey: string;
  readonly fetch?: typeof fetch | undefined;
  /** Injected so expiry is testable without waiting. */
  readonly now?: (() => number) | undefined;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user?: { id?: string; email?: string | null };
  error_description?: string;
  msg?: string;
  error?: string;
}

export interface AuthApi {
  /** Sends the email. The code and the link are both in it. */
  sendMagicLink(email: string): Promise<void>;
  /** Exchanges the six-digit code for a session. */
  verifyEmailCode(email: string, code: string): Promise<Session>;
  /** Exchanges Apple's identity token for a session. */
  signInWithApple(identityToken: string, nonce?: string): Promise<Session>;
  refresh(refreshToken: string): Promise<Session>;
}

export function createAuthApi(config: AuthApiConfig): AuthApi {
  const doFetch = (config.fetch ?? globalThis.fetch).bind(globalThis);
  const now = config.now ?? Date.now;
  const base = `${config.url.replace(/\/+$/, '')}/auth/v1`;

  async function post(path: string, body: unknown): Promise<TokenResponse> {
    const response = await doFetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: config.anonKey },
      body: JSON.stringify(body),
    });

    const payload = (await response.json().catch(() => ({}))) as TokenResponse;
    if (!response.ok) {
      throw new AuthError(
        response.status === 401 || response.status === 403 ? 'invalid' : 'malformed',
        payload.error_description ?? payload.msg ?? payload.error ?? `Sign-in failed (${response.status}).`,
      );
    }
    return payload;
  }

  function sessionFrom(payload: TokenResponse): Session {
    if (
      payload.access_token === undefined ||
      payload.refresh_token === undefined ||
      payload.user?.id === undefined
    ) {
      throw new AuthError('invalid', 'Sign-in returned no session.');
    }
    return {
      accessToken: payload.access_token,
      refreshToken: payload.refresh_token,
      // Supabase sends a duration; an absolute instant is what a caller needs.
      expiresAt: now() + (payload.expires_in ?? 3600) * 1000,
      userId: payload.user.id,
      email: payload.user.email ?? null,
    };
  }

  return {
    async sendMagicLink(email) {
      await post('/otp', { email, create_user: true });
    },
    async verifyEmailCode(email, code) {
      return sessionFrom(await post('/verify', { type: 'email', email, token: code }));
    },
    async signInWithApple(identityToken, nonce) {
      return sessionFrom(
        await post('/token?grant_type=id_token', {
          provider: 'apple',
          id_token: identityToken,
          ...(nonce === undefined ? {} : { nonce }),
        }),
      );
    },
    async refresh(refreshToken) {
      return sessionFrom(
        await post('/token?grant_type=refresh_token', { refresh_token: refreshToken }),
      );
    },
  };
}

/** Where a session survives a page reload. The web passes localStorage. */
export interface SessionStorage {
  read(): string | null;
  write(value: string | null): void;
}

export interface SessionStoreOptions {
  readonly api: AuthApi;
  readonly storage?: SessionStorage | undefined;
  readonly now?: (() => number) | undefined;
  /** Refresh this long before expiry. Default one minute. */
  readonly refreshMarginMs?: number | undefined;
}

/**
 * Holds the current session and keeps it fresh.
 *
 * `token()` is what the API client is given — a function rather than a string,
 * because a session refreshes and a client that captured the string once would
 * go on sending the expired one.
 */
export class SessionStore {
  #session: Session | null = null;
  #refreshing: Promise<Session> | null = null;

  readonly #api: AuthApi;
  readonly #storage: SessionStorage | undefined;
  readonly #now: () => number;
  readonly #margin: number;

  constructor(options: SessionStoreOptions) {
    this.#api = options.api;
    this.#storage = options.storage;
    this.#now = options.now ?? Date.now;
    this.#margin = options.refreshMarginMs ?? 60_000;

    const stored = this.#storage?.read();
    if (stored !== null && stored !== undefined) {
      try {
        this.#session = JSON.parse(stored) as Session;
      } catch {
        // A corrupt stored session is a signed-out user, not a crash.
        this.#storage?.write(null);
      }
    }
  }

  get session(): Session | null {
    return this.#session;
  }

  get signedIn(): boolean {
    return this.#session !== null;
  }

  adopt(session: Session): void {
    this.#session = session;
    this.#storage?.write(JSON.stringify(session));
  }

  signOut(): void {
    this.#session = null;
    this.#storage?.write(null);
  }

  /** The access token, refreshed if it is about to expire. */
  async accessToken(): Promise<string | null> {
    const session = this.#session;
    if (session === null) return null;
    if (session.expiresAt - this.#margin > this.#now()) return session.accessToken;

    // One refresh at a time: several requests waking at once must not each
    // spend the refresh token, which Supabase rotates on use.
    this.#refreshing ??= this.#api
      .refresh(session.refreshToken)
      .then((fresh) => {
        this.adopt(fresh);
        return fresh;
      })
      .catch((error: unknown) => {
        this.signOut();
        throw error;
      })
      .finally(() => {
        this.#refreshing = null;
      });

    return (await this.#refreshing).accessToken;
  }
}
