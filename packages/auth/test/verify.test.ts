/**
 * What a token is allowed to mean.
 *
 * The cases that matter are the refusals: a token signed with the wrong key,
 * one that has expired, one that nominates its own algorithm, and the
 * production configuration that has no Supabase project behind it. Each of
 * those is a way in if it is answered wrongly once.
 */

import { AuthError, bearerToken, createLocalVerifier, createSupabaseVerifier, createVerifier } from '@kiwi/auth';
import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';

const SECRET = 'a-test-secret-that-is-long-enough-for-hs256';
const key = new TextEncoder().encode(SECRET);
const ISSUER = 'https://project.supabase.co/auth/v1';

const verifier = createSupabaseVerifier({
  supabaseUrl: 'https://project.supabase.co',
  supabaseJwtSecret: SECRET,
});

async function token(payload: Record<string, unknown>, options: { expired?: boolean; secret?: Uint8Array } = {}) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(ISSUER)
    .setAudience('authenticated')
    .setIssuedAt(options.expired === true ? 1_700_000_000 : undefined)
    .setExpirationTime(options.expired === true ? 1_700_000_100 : '1h')
    .sign(options.secret ?? key);
}

describe('bearerToken', () => {
  it('reads the token out of the header', () => {
    expect(bearerToken('Bearer abc.def.ghi')).toBe('abc.def.ghi');
    expect(bearerToken('bearer abc')).toBe('abc');
  });

  it('names what was wrong, because the two failures have different fixes', () => {
    expect(() => bearerToken(undefined)).toThrow(/needs an Authorization header/);
    expect(() => bearerToken('abc')).toThrow(/must read "Bearer <token>"/);
  });
});

describe('a Supabase token', () => {
  it('identifies the user it was issued for', async () => {
    const user = await verifier.verify(await token({ sub: 'user-1', email: 'a@example.com' }));
    expect(user).toMatchObject({ id: 'user-1', email: 'a@example.com' });
  });

  it('grants read only, unless it says otherwise', async () => {
    const plain = await verifier.verify(await token({ sub: 'user-1' }));
    expect(plain.scopes).toEqual(['read']);

    const writable = await verifier.verify(
      await token({ sub: 'user-1', app_metadata: { kiwi_scopes: ['read', 'write'] } }),
    );
    expect(writable.scopes).toEqual(['read', 'write']);
  });

  it('is refused when signed with another key', async () => {
    const other = new TextEncoder().encode('a-different-secret-of-sufficient-length');
    await expect(verifier.verify(await token({ sub: 'user-1' }, { secret: other }))).rejects.toThrow(
      AuthError,
    );
  });

  it('is refused when it has expired, and says so', async () => {
    await expect(
      verifier.verify(await token({ sub: 'user-1' }, { expired: true })),
    ).rejects.toMatchObject({ code: 'expired' });
  });

  it('is refused when it names no subject', async () => {
    await expect(verifier.verify(await token({ email: 'a@example.com' }))).rejects.toMatchObject({
      code: 'invalid',
    });
  });

  it('is refused when it comes from another project', async () => {
    const foreign = await new SignJWT({ sub: 'user-1' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('https://someone-else.supabase.co/auth/v1')
      .setAudience('authenticated')
      .setExpirationTime('1h')
      .sign(key);
    await expect(verifier.verify(foreign)).rejects.toThrow(AuthError);
  });

  it('is refused when it is unsigned, whatever its header claims', async () => {
    // The algorithm comes from the configuration, never from the token, so
    // "alg": "none" is simply a token that fails to verify.
    const unsigned = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${Buffer.from(
      JSON.stringify({ sub: 'user-1', aud: 'authenticated', iss: ISSUER }),
    ).toString('base64url')}.`;
    await expect(verifier.verify(unsigned)).rejects.toThrow(AuthError);
  });
});

describe('the local verifier', () => {
  const local = createLocalVerifier();

  it('names a user and grants read', async () => {
    expect(await local.verify('local:dave')).toMatchObject({ id: 'dave', scopes: ['read'] });
  });

  it('grants write only when asked', async () => {
    expect((await local.verify('local:dave:write')).scopes).toEqual(['read', 'write']);
  });

  it('refuses anything that is not a local token', async () => {
    await expect(local.verify('dave')).rejects.toThrow(AuthError);
    await expect(local.verify('local:')).rejects.toThrow(AuthError);
  });
});

describe('choosing a verifier from the environment', () => {
  it('uses Supabase when it is configured', () => {
    expect(createVerifier({ SUPABASE_JWT_SECRET: SECRET } as NodeJS.ProcessEnv).mode).toBe('supabase');
  });

  it('falls back to local tokens in development', () => {
    expect(createVerifier({} as NodeJS.ProcessEnv).mode).toBe('local');
  });

  it('refuses to start in production without a project', () => {
    // The failure belongs at startup, where it is a deployment error, rather
    // than at the first request, where it would be a breach.
    expect(() => createVerifier({ NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toThrow(
      /refused in production/,
    );
  });
});
