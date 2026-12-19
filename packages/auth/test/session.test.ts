/**
 * Signing in and staying signed in.
 *
 * The interesting case is not the happy one: it is the token that expires
 * mid-session. Supabase rotates the refresh token on use, so two requests
 * refreshing at once would spend it twice and sign the user out. That is the
 * behaviour most of this file is about.
 */

import { AuthError, SessionStore, createAuthApi, type AuthApi, type Session } from '@kiwi/auth';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const URL_BASE = 'https://project.supabase.co';
let clock = 1_000_000;
const now = () => clock;

function stubFetch(handler: (url: string, body: unknown) => { status?: number; json: unknown }) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    const { status = 200, json } = handler(url, body);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => json,
    } as Response;
  });
}

const sessionPayload = (overrides: Record<string, unknown> = {}) => ({
  access_token: 'access-1',
  refresh_token: 'refresh-1',
  expires_in: 3600,
  user: { id: 'user-1', email: 'dave@example.com' },
  ...overrides,
});

beforeEach(() => {
  clock = 1_000_000;
});

describe('magic link', () => {
  it('asks Supabase to send the email, and creates the user if new', async () => {
    const fetchImpl = stubFetch(() => ({ json: {} }));
    const api = createAuthApi({ url: URL_BASE, anonKey: 'anon', fetch: fetchImpl, now });

    await api.sendMagicLink('dave@example.com');

    expect(fetchImpl).toHaveBeenCalledWith(
      `${URL_BASE}/auth/v1/otp`,
      expect.objectContaining({ method: 'POST' }),
    );
    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    expect(body).toEqual({ email: 'dave@example.com', create_user: true });
  });

  it('turns the six-digit code into a session with an absolute expiry', async () => {
    const api = createAuthApi({
      url: URL_BASE,
      anonKey: 'anon',
      fetch: stubFetch(() => ({ json: sessionPayload() })),
      now,
    });

    const session = await api.verifyEmailCode('dave@example.com', '123456');

    expect(session).toMatchObject({ accessToken: 'access-1', userId: 'user-1' });
    // A duration is useless to a caller a minute later; an instant is not.
    expect(session.expiresAt).toBe(clock + 3_600_000);
  });

  it('reports what Supabase said when the code is wrong', async () => {
    const api = createAuthApi({
      url: URL_BASE,
      anonKey: 'anon',
      fetch: stubFetch(() => ({ status: 403, json: { error_description: 'Token has expired' } })),
      now,
    });

    await expect(api.verifyEmailCode('dave@example.com', '000000')).rejects.toThrow(
      /Token has expired/,
    );
  });
});

describe('Sign in with Apple', () => {
  it('exchanges the identity token for a session', async () => {
    const fetchImpl = stubFetch(() => ({ json: sessionPayload() }));
    const api = createAuthApi({ url: URL_BASE, anonKey: 'anon', fetch: fetchImpl, now });

    await api.signInWithApple('apple-identity-token', 'a-nonce');

    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain('grant_type=id_token');
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
      provider: 'apple',
      id_token: 'apple-identity-token',
      nonce: 'a-nonce',
    });
  });

  it('refuses a response with no session in it', async () => {
    const api = createAuthApi({
      url: URL_BASE,
      anonKey: 'anon',
      fetch: stubFetch(() => ({ json: { access_token: 'only-half' } })),
      now,
    });
    await expect(api.signInWithApple('t')).rejects.toThrow(AuthError);
  });
});

describe('SessionStore', () => {
  const session = (expiresAt: number): Session => ({
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    expiresAt,
    userId: 'user-1',
    email: null,
  });

  /** Only `refresh` is exercised here, so the rest of the API is left out. */
  const storeWith = (refresh: AuthApi['refresh']) =>
    new SessionStore({ api: { refresh } as AuthApi, now });

  it('returns null when nobody is signed in', async () => {
    const store = storeWith(vi.fn());
    expect(store.signedIn).toBe(false);
    expect(await store.accessToken()).toBeNull();
  });

  it('returns the token while it is still good', async () => {
    const refresh = vi.fn();
    const store = storeWith(refresh);
    store.adopt(session(clock + 600_000));

    expect(await store.accessToken()).toBe('access-1');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('refreshes before expiry rather than after it', async () => {
    // Expiring in 30 seconds is already too late to start a request with.
    const refresh = vi.fn(async () => ({ ...session(clock + 3_600_000), accessToken: 'access-2' }));
    const store = storeWith(refresh);
    store.adopt(session(clock + 30_000));

    expect(await store.accessToken()).toBe('access-2');
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('refreshes once when several requests wake at the same moment', async () => {
    // Supabase rotates the refresh token on use: spending it twice signs the
    // user out in the middle of their session.
    const refresh = vi.fn(async () => ({ ...session(clock + 3_600_000), accessToken: 'access-2' }));
    const store = storeWith(refresh);
    store.adopt(session(clock - 1));

    const tokens = await Promise.all([store.accessToken(), store.accessToken(), store.accessToken()]);

    expect(tokens).toEqual(['access-2', 'access-2', 'access-2']);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('signs out when the refresh itself fails', async () => {
    const refresh = vi.fn(async () => {
      throw new AuthError('expired', 'Refresh token not found');
    });
    const store = storeWith(refresh);
    store.adopt(session(clock - 1));

    await expect(store.accessToken()).rejects.toThrow(AuthError);
    expect(store.signedIn).toBe(false);
  });

  it('survives a reload, and a corrupt stored session signs the user out', async () => {
    const written: (string | null)[] = [];
    const storage = {
      read: () => JSON.stringify(session(clock + 600_000)),
      write: (value: string | null) => void written.push(value),
    };
    const restored = new SessionStore({ api: { refresh: vi.fn() } as unknown as AuthApi, storage, now });
    expect(restored.signedIn).toBe(true);

    const corrupt = new SessionStore({
      api: { refresh: vi.fn() } as unknown as AuthApi,
      storage: { read: () => 'not json', write: (value) => void written.push(value) },
      now,
    });
    expect(corrupt.signedIn).toBe(false);
    expect(written).toContain(null);
  });
});
