/**
 * Signing in from the emailed link.
 *
 * This is the path that is hard to try by hand — every real link is valid once
 * and then never again — so the parsing is pinned here instead: what counts as
 * a link, what is read out of one, and what a person is told when it is not.
 *
 * Supabase is deliberately not configured in this environment, which is the
 * same state as a local `pnpm dev`. The hash path still works there, because
 * the tokens are in the link itself and nothing has to be exchanged.
 */

import { describe, expect, it } from 'vitest';
import { adoptSessionFromLocation, sessionFromEmailLink } from '../src/session.ts';

/** A token with just the claims the client reads, unsigned — as production's is, to it. */
const jwt = (claims: Record<string, unknown>): string => {
  const base64url = (value: object) =>
    Buffer.from(JSON.stringify(value))
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url(claims)}.signature`;
};

const linkWithTokens = (claims: Record<string, unknown>, extra = ''): string =>
  `https://kiwi.example/#access_token=${jwt(claims)}&refresh_token=r-123&expires_in=3600${extra}`;

describe('sessionFromEmailLink', () => {
  it('takes the session out of a link that already redirected', async () => {
    const session = await sessionFromEmailLink(
      linkWithTokens({ sub: 'user-123', email: 'dave@example.com' }),
    );

    expect(session.userId).toBe('user-123');
    expect(session.email).toBe('dave@example.com');
    expect(session.refreshToken).toBe('r-123');
    expect(session.expiresAt).toBeGreaterThan(Date.now());
  });

  it('reads a unicode claim correctly rather than mangling it', async () => {
    // atob alone returns bytes, not characters: without decoding them as UTF-8
    // a non-ASCII address comes back as mojibake.
    const session = await sessionFromEmailLink(
      linkWithTokens({ sub: 'user-123', email: 'dāvé@example.com' }),
    );
    expect(session.email).toBe('dāvé@example.com');
  });

  it('survives a token it cannot read, rather than throwing on the way', async () => {
    const link = 'https://kiwi.example/#access_token=not-a-jwt&refresh_token=r-123';
    // No `sub` to be had, so there is no user and it says so plainly.
    await expect(sessionFromEmailLink(link)).rejects.toThrow('no user');
  });

  it('tolerates a nonsense expires_in instead of producing NaN', async () => {
    const link = `https://kiwi.example/#access_token=${jwt({ sub: 'u' })}&refresh_token=r&expires_in=abc`;
    const session = await sessionFromEmailLink(link);
    expect(Number.isFinite(session.expiresAt)).toBe(true);
    expect(session.expiresAt).toBeGreaterThan(Date.now());
  });

  it('says what to do when the text is not a link at all', async () => {
    await expect(sessionFromEmailLink('123456')).rejects.toThrow(
      /does not look like a link/,
    );
  });

  it('says what to do when the link carries no token', async () => {
    await expect(sessionFromEmailLink('https://kiwi.example/welcome')).rejects.toThrow(
      /no sign-in token/,
    );
  });
});

describe('adoptSessionFromLocation', () => {
  it('does nothing when there is no session store to adopt into', () => {
    // Which is the state of a local dev run: no Supabase project configured.
    expect(adoptSessionFromLocation()).toBe(false);
  });
});
