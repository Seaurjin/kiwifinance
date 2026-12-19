/**
 * Token verification.
 *
 * Two modes, chosen by configuration and never by the token itself:
 *
 *   **supabase** — a JWT from Supabase Auth, which is what magic links and
 *   Sign in with Apple both produce. Verified against the project's JWT
 *   secret (HS256) or its published keys (JWKS), with the algorithm fixed by
 *   the configuration rather than read from the token's own header. That is
 *   the difference between a check and a formality: a token that nominates
 *   its own algorithm can nominate "none".
 *
 *   **local** — development only. There is no Supabase project yet, and the
 *   whole app has to keep running without one, so a token of the form
 *   `local:<user-id>` names a user. It refuses to exist when NODE_ENV is
 *   production, and it says so loudly in the startup log.
 */

import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { AuthError, type AuthUser, type Scope, type TokenVerifier } from './types.ts';

export interface VerifierConfig {
  /** `https://<project>.supabase.co`. Fixes the issuer and the JWKS URL. */
  readonly supabaseUrl?: string | undefined;
  /** The project's JWT secret, for HS256 projects. */
  readonly supabaseJwtSecret?: string | undefined;
  /** Allows the local verifier. Never set this in production. */
  readonly allowLocal?: boolean | undefined;
}

const AUDIENCE = 'authenticated';
const ASYMMETRIC_ALGS = ['RS256', 'ES256'];

/**
 * Scopes constrain *delegated* access — an MCP connection the user handed to
 * another AI. They do not constrain the owner's own app, which reaches the
 * API as the owner and may do anything with its own ledger.
 *
 * The default is read-only. A token that says nothing about scopes grants
 * nothing beyond reading, so forgetting to set the claim cannot hand an
 * outside model the ability to write.
 */
function scopesFrom(payload: JWTPayload): readonly Scope[] {
  const metadata = payload['app_metadata'];
  const claimed =
    typeof metadata === 'object' && metadata !== null
      ? (metadata as Record<string, unknown>)['kiwi_scopes']
      : undefined;

  if (!Array.isArray(claimed)) return ['read'];
  const scopes = claimed.filter((scope): scope is Scope => scope === 'read' || scope === 'write');
  return scopes.includes('write') ? ['read', 'write'] : ['read'];
}

function userFrom(payload: JWTPayload): AuthUser {
  if (typeof payload.sub !== 'string' || payload.sub === '') {
    throw new AuthError('invalid', 'The token names no subject, so it identifies nobody.');
  }
  const email = payload['email'];
  return {
    id: payload.sub,
    email: typeof email === 'string' ? email : null,
    scopes: scopesFrom(payload),
  };
}

/** Everything jose can throw, turned into one error the API knows how to answer. */
function asAuthError(cause: unknown): AuthError {
  const code = (cause as { code?: string } | null)?.code;
  if (code === 'ERR_JWT_EXPIRED') {
    return new AuthError('expired', 'That session has expired. Sign in again.');
  }
  return new AuthError('invalid', 'That token is not valid for this project.');
}

export function createSupabaseVerifier(config: VerifierConfig): TokenVerifier {
  const issuer = config.supabaseUrl === undefined ? undefined : `${config.supabaseUrl}/auth/v1`;

  if (config.supabaseJwtSecret !== undefined && config.supabaseJwtSecret !== '') {
    const key = new TextEncoder().encode(config.supabaseJwtSecret);
    return {
      mode: 'supabase',
      describe: `Supabase JWTs, HS256${issuer === undefined ? '' : `, issuer ${issuer}`}`,
      async verify(token) {
        try {
          const { payload } = await jwtVerify(token, key, {
            algorithms: ['HS256'],
            audience: AUDIENCE,
            ...(issuer !== undefined ? { issuer } : {}),
          });
          return userFrom(payload);
        } catch (cause) {
          throw cause instanceof AuthError ? cause : asAuthError(cause);
        }
      },
    };
  }

  if (config.supabaseUrl === undefined || config.supabaseUrl === '') {
    throw new AuthError(
      'not_configured',
      'Set SUPABASE_URL (and SUPABASE_JWT_SECRET for an HS256 project) before starting with authentication on.',
    );
  }

  const jwks: JWTVerifyGetKey = createRemoteJWKSet(
    new URL(`${config.supabaseUrl}/auth/v1/.well-known/jwks.json`),
  );

  return {
    mode: 'supabase',
    describe: `Supabase JWTs, ${ASYMMETRIC_ALGS.join('/')} via JWKS, issuer ${issuer}`,
    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, jwks, {
          algorithms: ASYMMETRIC_ALGS,
          audience: AUDIENCE,
          ...(issuer !== undefined ? { issuer } : {}),
        });
        return userFrom(payload);
      } catch (cause) {
        throw cause instanceof AuthError ? cause : asAuthError(cause);
      }
    },
  };
}

/**
 * Development only: `local:<user-id>`, or `local:<user-id>:write` for a
 * connection that may also write.
 *
 * It exists so that the whole product — capture, reports, MCP — runs with no
 * account and no network, which is also what makes the test suite able to
 * exercise two different users without a Supabase project.
 */
export function createLocalVerifier(): TokenVerifier {
  return {
    mode: 'local',
    describe: 'LOCAL development tokens ("local:<user-id>") — not for production',
    async verify(token) {
      const parts = token.split(':');
      if (parts[0] !== 'local' || parts[1] === undefined || parts[1] === '') {
        throw new AuthError('invalid', 'A local token looks like "local:<user-id>".');
      }
      // Read-only unless the token says otherwise, exactly as a real one.
      return {
        id: parts[1],
        email: null,
        scopes: parts[2] === 'write' ? (['read', 'write'] as const) : (['read'] as const),
      };
    },
  };
}

/**
 * Picks the verifier from the environment.
 *
 * The rule that matters: production never silently falls back to local
 * tokens. Without Supabase configuration in production this throws at
 * startup, where it is a deployment error, rather than at the first request,
 * where it would be a breach.
 */
export function createVerifier(env: NodeJS.ProcessEnv = process.env): TokenVerifier {
  const supabaseUrl = env['SUPABASE_URL'];
  const secret = env['SUPABASE_JWT_SECRET'];
  const isProduction = env['NODE_ENV'] === 'production';

  if ((supabaseUrl ?? '') !== '' || (secret ?? '') !== '') {
    return createSupabaseVerifier({ supabaseUrl, supabaseJwtSecret: secret });
  }

  if (isProduction) {
    throw new AuthError(
      'not_configured',
      'No SUPABASE_URL or SUPABASE_JWT_SECRET is set, and local development tokens are refused in production.',
    );
  }

  return createLocalVerifier();
}
