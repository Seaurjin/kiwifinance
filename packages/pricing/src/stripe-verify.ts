/**
 * Proving that a webhook really came from Stripe.
 *
 * Kept out of `index.ts` on purpose: it needs `node:crypto`, and the iPhone
 * app imports this package for its price list. A React Native bundler asked
 * to resolve `node:crypto` fails the build, so the server reaches for
 * `@kiwi/pricing/stripe-verify` and the app never sees it.
 *
 * This is the only credential in the whole web-checkout path. There is no
 * secret API key, because Payment Links need none — which means the worst a
 * leak of this secret allows is a forged entitlement, not a refund or a
 * charge.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

/** Stripe's default, and long enough for a slow retry to still verify. */
export const DEFAULT_TOLERANCE_SECONDS = 300;

export interface VerifyOptions {
  readonly toleranceSeconds?: number;
  /** Injected so a test is not a hostage to the clock. */
  readonly nowSeconds?: number;
}

export type VerifyResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly why: string };

/**
 * Parses `t=1699999999,v1=abc...,v0=...`.
 *
 * Several `v1` entries can appear while a secret is being rotated, and all of
 * them have to be tried: accepting only the first breaks every delivery
 * during a rollover, which is exactly when nobody is watching.
 */
export function parseSignatureHeader(header: string): {
  timestamp: number | null;
  signatures: string[];
} {
  let timestamp: number | null = null;
  const signatures: string[] = [];

  for (const part of header.split(',')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();

    if (key === 't') {
      const seconds = Number(value);
      if (Number.isFinite(seconds)) timestamp = seconds;
    } else if (key === 'v1') {
      signatures.push(value);
    }
  }

  return { timestamp, signatures };
}

/**
 * Verifies the `Stripe-Signature` header against the raw body.
 *
 * Three things have to hold, and each is a separate attack if it does not:
 *
 * - The signature matches, which is what makes the body Stripe's.
 * - It is compared in constant time, so a wrong answer leaks nothing about
 *   how wrong it was.
 * - The timestamp is recent, which is what stops a genuine old delivery —
 *   "this subscription is active" from three months ago — being replayed.
 *
 * **The body must be the exact bytes received.** A body that has been parsed
 * and re-serialised will not verify, and the route reads the raw buffer for
 * that reason. This function never parses: it takes the string and returns
 * yes or no.
 */
export function verifyStripeSignature(
  rawBody: string,
  header: string,
  secret: string,
  options: VerifyOptions = {},
): VerifyResult {
  if (secret === '') return { ok: false, why: 'no signing secret is configured' };
  if (header === '') return { ok: false, why: 'no signature header' };

  const { timestamp, signatures } = parseSignatureHeader(header);
  if (timestamp === null) return { ok: false, why: 'no timestamp in the signature header' };
  if (signatures.length === 0) return { ok: false, why: 'no v1 signature in the header' };

  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > tolerance) {
    return { ok: false, why: 'the signature is outside the tolerance window' };
  }

  const expected = createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
  const expectedBytes = Buffer.from(expected, 'utf8');

  for (const offered of signatures) {
    const offeredBytes = Buffer.from(offered, 'utf8');
    // Length is checked first because timingSafeEqual throws on a mismatch.
    // That check is not itself constant-time, and it does not need to be: the
    // length of a hex SHA-256 digest is not a secret.
    if (offeredBytes.length === expectedBytes.length && timingSafeEqual(offeredBytes, expectedBytes)) {
      return { ok: true };
    }
  }

  return { ok: false, why: 'the signature does not match' };
}
