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

// ---------------------------------------------------------------------------
// The second reward: a month when the friend actually pays
// ---------------------------------------------------------------------------

/**
 * A month of Plus, to the referrer, when the person they brought pays.
 *
 * Thirty days rather than "one billing cycle", because Kiwi holds no API key
 * that can move money (see docs/13-web-checkout.md) and therefore cannot skip
 * a cycle at the processor, issue a coupon, or refund anything. What it can
 * do honestly is grant the thing it owns: access. So the reward is days of
 * Plus, granted by us, and the wording everywhere says exactly that.
 *
 * Thirty is a flat number and not a calendar month on purpose. "A month"
 * meaning 28 days in February is the kind of small dishonesty that costs more
 * in support replies than the three days are worth.
 */
export const GIVE_A_MONTH_DAYS = 30;

/**
 * The most this can grant one account, in days. Twelve months.
 *
 * Unlike the sign-up cap, this one is not really an anti-abuse measure: to
 * farm it you would have to *pay* for each account you referred, which costs
 * more than the month it earns. It is here because an unbounded grant driven
 * by an inbound webhook is an invitation, and because a number a webhook can
 * raise without limit is a number nobody is watching.
 *
 * Somebody who brings twelve paying customers has earned far more than this,
 * and at that point the right answer is a conversation rather than a counter.
 */
export const GIVE_A_MONTH_MAX_DAYS = 360;

/** Days earned from referred friends who went on to pay. */
export function giveAMonthDaysEarned(payingFriends: number): number {
  return Math.min(Math.max(payingFriends, 0) * GIVE_A_MONTH_DAYS, GIVE_A_MONTH_MAX_DAYS);
}

export interface PaidReferralOutcome {
  readonly ok: boolean;
  /** Days granted to the referrer. Zero when refused or at the cap. */
  readonly days: number;
  readonly why?: 'no-referrer' | 'your-own-code' | 'already-paid-out' | 'at-the-cap';
}

/**
 * Whether a friend's first payment earns their referrer a month.
 *
 * Pure. The route does the lookups and the writes; the one idempotency
 * guarantee that matters — once per *friend*, however many times a processor
 * redelivers the event — belongs in the database, as a primary key, not here.
 */
export function judgePaidReferral(input: {
  readonly payer: string;
  readonly referrer: string | null;
  readonly alreadyPaidOut: boolean;
  readonly referrerDaysSoFar: number;
}): PaidReferralOutcome {
  if (input.referrer === null) return { ok: false, days: 0, why: 'no-referrer' };
  if (input.referrer === input.payer) return { ok: false, days: 0, why: 'your-own-code' };
  if (input.alreadyPaidOut) return { ok: false, days: 0, why: 'already-paid-out' };
  if (input.referrerDaysSoFar >= GIVE_A_MONTH_MAX_DAYS) {
    return { ok: false, days: 0, why: 'at-the-cap' };
  }

  // Never overshoot the cap, even when the last grant straddles it.
  const room = GIVE_A_MONTH_MAX_DAYS - input.referrerDaysSoFar;
  return { ok: true, days: Math.min(GIVE_A_MONTH_DAYS, room) };
}

/**
 * A granted month that has not been used yet.
 *
 * Granted days cannot simply be added to the referrer's trial the moment they
 * are earned, because the referrer may be *paying* — and a trial that runs
 * underneath a live subscription expires in calendar time while the
 * subscription covers it, which would mean the reward silently evaporated.
 * So a grant to a paying account is **held**, and spent the moment the
 * account is no longer covered.
 */
export interface Credit {
  /** Days ever granted. */
  readonly granted: number;
  /** Days already turned into trial time. */
  readonly spent: number;
}

export const NO_CREDIT: Credit = { granted: 0, spent: 0 };

export function creditBalance(credit: Credit): number {
  return Math.max(0, credit.granted - credit.spent);
}

/**
 * How many held days to spend right now, if any.
 *
 * Spend only when a paid subscription is not currently covering the account
 * — otherwise the days would run down behind a subscription that already
 * grants everything they buy. Spend the whole balance at once rather than a
 * month at a time: a person with ninety held days should see ninety, not be
 * surprised by two more renewals of a gift they had forgotten about.
 */
export function creditToSpend(input: {
  readonly credit: Credit;
  readonly subscription: Subscription;
  readonly nowIso: string;
}): number {
  const balance = creditBalance(input.credit);
  if (balance === 0) return 0;

  const covered =
    input.subscription.plan !== 'free' &&
    ((input.subscription.expiresAt !== null &&
      Date.parse(input.subscription.expiresAt) > Date.parse(input.nowIso)) ||
      input.subscription.inGracePeriod === true);

  return covered ? 0 : balance;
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
