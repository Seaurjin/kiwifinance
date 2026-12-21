/**
 * What a referral is worth.
 *
 * Both sides get trial days, which is the only reward this product can give
 * away honestly before it has revenue: it costs the model budget and nothing
 * else, it needs no store credit, no coupon and no refund path, and if the
 * referral scheme turns out to be a bad idea it can be switched off without
 * anybody being owed money.
 *
 * **The cap is the anti-abuse mechanism and it is the whole of it.** Making
 * accounts to refer yourself is not hard and no amount of email checking
 * makes it hard, so the design assumes it will happen and bounds the damage:
 * ninety days is a season of Plus, and a person willing to create six
 * accounts to get it has told us something about how much they want the
 * product rather than cost us anything we were collecting.
 */

import { type Subscription } from './entitlement.ts';

/** Days added to each side of a successful referral. */
export const REFERRAL_DAYS = 14;

/**
 * The most any one account can earn this way, in days.
 *
 * Reached at six referrals. Past it the code keeps working and the count
 * keeps rising — the person sharing it should not discover their link has
 * quietly stopped doing anything — but no further days are granted, and the
 * API says so rather than implying otherwise.
 */
export const REFERRAL_MAX_DAYS = 90;

/** Days earned by somebody whose code has been used this many times. */
export function referralDaysEarned(claims: number): number {
  return Math.min(Math.max(claims, 0) * REFERRAL_DAYS, REFERRAL_MAX_DAYS);
}

/** Whether another claim on this code would still be worth anything. */
export function referralStillPays(claims: number): boolean {
  return referralDaysEarned(claims) < REFERRAL_MAX_DAYS;
}

function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * 86_400_000).toISOString();
}

/**
 * Extends a trial, from today or from where it already ended.
 *
 * Whichever is later. Extending from "now" would quietly shorten a trial that
 * still had a week to run, and extending from an expiry in the past would
 * grant days that had already gone.
 */
export function extendTrial(
  subscription: Subscription,
  days: number,
  nowIso: string,
): Subscription {
  const from =
    subscription.trialEndsAt !== null && Date.parse(subscription.trialEndsAt) > Date.parse(nowIso)
      ? subscription.trialEndsAt
      : nowIso;

  return { ...subscription, trialEndsAt: addDays(from, days) };
}

export type ReferralRefusal =
  | 'unknown-code'
  | 'your-own-code'
  | 'already-claimed';

export interface ReferralOutcome {
  readonly ok: boolean;
  readonly why?: ReferralRefusal;
  /** Days the claimant gained. Zero on a refusal. */
  readonly days: number;
  /** Days the referrer gained — zero once they are at the cap. */
  readonly referrerDays: number;
}

/**
 * Whether this claim stands, and what each side gets.
 *
 * Pure, so that the rules can be read in one place and tested without a
 * database. The route does the lookups and the writes; this decides.
 *
 * Note which refusal is which. An unknown code and somebody else's code are
 * reported differently, because they are different mistakes and a person who
 * mistyped should be told to check it. Their own code is reported plainly
 * too: it is the first thing anybody tries, and refusing with a vague error
 * reads like a bug rather than a rule.
 */
export function judgeReferral(input: {
  readonly claimant: string;
  readonly referrer: string | null;
  readonly alreadyClaimed: boolean;
  readonly referrerClaims: number;
}): ReferralOutcome {
  if (input.alreadyClaimed) return { ok: false, why: 'already-claimed', days: 0, referrerDays: 0 };
  if (input.referrer === null) return { ok: false, why: 'unknown-code', days: 0, referrerDays: 0 };
  if (input.referrer === input.claimant) {
    return { ok: false, why: 'your-own-code', days: 0, referrerDays: 0 };
  }

  return {
    ok: true,
    days: REFERRAL_DAYS,
    referrerDays: referralStillPays(input.referrerClaims) ? REFERRAL_DAYS : 0,
  };
}
