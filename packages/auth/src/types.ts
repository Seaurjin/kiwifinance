/**
 * Who is asking.
 *
 * FR-ACC-02 is one sentence — a user may only read and write their own data —
 * and it is the kind of sentence that is true until the one route that forgot
 * to check. So the identity is a value that routes receive rather than
 * something they look up: a handler cannot forget to ask for what it was
 * handed.
 */

/** What a connection may do. The API gives an owner both; MCP is narrower. */
export type Scope = 'read' | 'write';

export interface AuthUser {
  /** Stable across sessions and devices. The owner id on every ledger. */
  readonly id: string;
  readonly email: string | null;
  readonly scopes: readonly Scope[];
}

export type AuthFailure =
  | 'missing'
  | 'malformed'
  | 'invalid'
  | 'expired'
  | 'not_configured';

export class AuthError extends Error {
  constructor(
    readonly code: AuthFailure,
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export interface TokenVerifier {
  /** 'supabase' in production; 'local' is the offline development mode. */
  readonly mode: 'supabase' | 'local';
  /** A sentence for the startup log, so the running mode is never a guess. */
  readonly describe: string;
  verify(token: string): Promise<AuthUser>;
}

/** Pulls the token out of `Authorization: Bearer …`. */
export function bearerToken(header: string | undefined | null): string {
  if (header === undefined || header === null || header.trim() === '') {
    throw new AuthError('missing', 'This endpoint needs an Authorization header.');
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (match?.[1] === undefined) {
    throw new AuthError('malformed', 'The Authorization header must read "Bearer <token>".');
  }
  return match[1].trim();
}
