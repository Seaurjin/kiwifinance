/**
 * What a referral is worth, and what it refuses to be worth.
 *
 * The cap is the anti-abuse mechanism and these tests are what hold it in
 * place. Everything else here is arithmetic about dates, which is still worth
 * testing because the obvious implementation — add days to today — quietly
 * shortens a trial that still had a week to run.
 */

import { describe, expect, it } from 'vitest';
import {
  NO_SUBSCRIPTION,
  REFERRAL_DAYS,
  REFERRAL_MAX_DAYS,
  TRIAL_DAYS,
  entitlementOf,
  extendTrial,
  judgeReferral,
  referralDaysEarned,
  referralStillPays,
} from '../src/index.ts';

const NOW = '2026-12-21T00:00:00.000Z';
const days = (iso: string, n: number) => new Date(Date.parse(iso) + n * 86_400_000).toISOString();

describe('what a code earns', () => {
  it('pays per claim', () => {
    expect(referralDaysEarned(0)).toBe(0);
    expect(referralDaysEarned(1)).toBe(REFERRAL_DAYS);
    expect(referralDaysEarned(3)).toBe(3 * REFERRAL_DAYS);
  });

  it('stops at the cap', () => {
    // Making accounts to refer yourself is not hard and no amount of email
    // checking makes it hard. The design assumes it happens and bounds it.
    expect(referralDaysEarned(100)).toBe(REFERRAL_MAX_DAYS);
    expect(referralStillPays(0)).toBe(true);
    expect(referralStillPays(100)).toBe(false);
  });

  it('treats a negative count as none', () => {
    expect(referralDaysEarned(-5)).toBe(0);
  });
});

describe('extendTrial', () => {
  it('adds to a trial that is still running, rather than restarting it', () => {
    // Extending from "now" would take a week off somebody for accepting a
    // reward, which is the opposite of what it is for.
    const running = { ...NO_SUBSCRIPTION, trialEndsAt: days(NOW, 7) };
    expect(extendTrial(running, 14, NOW).trialEndsAt).toBe(days(NOW, 21));
  });

  it('adds to today when the trial has already ended', () => {
    const over = { ...NO_SUBSCRIPTION, trialEndsAt: days(NOW, -30) };
    expect(extendTrial(over, 14, NOW).trialEndsAt).toBe(days(NOW, 14));
  });

  it('starts one for somebody who never had one', () => {
    expect(extendTrial(NO_SUBSCRIPTION, 14, NOW).trialEndsAt).toBe(days(NOW, 14));
  });

  it('changes nothing else about the subscription', () => {
    const paid = { plan: 'pro', expiresAt: days(NOW, 300), trialEndsAt: null } as const;
    const extended = extendTrial(paid, 14, NOW);
    expect(extended.plan).toBe('pro');
    expect(extended.expiresAt).toBe(paid.expiresAt);
  });

  it('actually buys the person something', () => {
    // The end of the chain: days granted have to become an entitlement, or
    // this whole module is bookkeeping nobody feels.
    const extended = extendTrial(NO_SUBSCRIPTION, REFERRAL_DAYS, NOW);
    const entitlement = entitlementOf(extended, NOW);
    expect(entitlement.onTrial).toBe(true);
    expect(entitlement.plan).not.toBe('free');
    expect(entitlement.trialDaysLeft).toBe(REFERRAL_DAYS);
  });

  it('is worth less than the trial everybody already gets, on its own', () => {
    // Worth knowing when the numbers are tuned: a referral is a top-up, not
    // a second free month.
    expect(REFERRAL_DAYS).toBeLessThanOrEqual(TRIAL_DAYS);
  });
});

describe('judgeReferral', () => {
  const base = { claimant: 'dave', referrer: 'sam', alreadyClaimed: false, referrerClaims: 0 };

  it('pays both sides', () => {
    expect(judgeReferral(base)).toEqual({
      ok: true,
      days: REFERRAL_DAYS,
      referrerDays: REFERRAL_DAYS,
    });
  });

  it('still pays the claimant once the referrer is capped', () => {
    // Their link should not quietly stop working for the person they sent it
    // to because of a limit that is about the sender.
    const outcome = judgeReferral({ ...base, referrerClaims: 99 });
    expect(outcome.ok).toBe(true);
    expect(outcome.days).toBe(REFERRAL_DAYS);
    expect(outcome.referrerDays).toBe(0);
  });

  it('refuses your own code, and says so plainly', () => {
    // The first thing anybody tries. A vague error here reads as a bug.
    expect(judgeReferral({ ...base, referrer: 'dave' })).toMatchObject({
      ok: false,
      why: 'your-own-code',
    });
  });

  it('tells an unknown code apart from somebody else\'s', () => {
    expect(judgeReferral({ ...base, referrer: null })).toMatchObject({
      ok: false,
      why: 'unknown-code',
    });
  });

  it('refuses a second claim, whatever the code', () => {
    expect(judgeReferral({ ...base, alreadyClaimed: true })).toMatchObject({
      ok: false,
      why: 'already-claimed',
    });
  });

  it('checks the second claim before the code exists', () => {
    // Otherwise a nonsense code tells somebody who has already claimed that
    // their code was wrong, and they go looking for a better one.
    expect(judgeReferral({ ...base, referrer: null, alreadyClaimed: true }).why).toBe(
      'already-claimed',
    );
  });

  it('grants nothing on any refusal', () => {
    for (const bad of [
      { ...base, referrer: null },
      { ...base, referrer: 'dave' },
      { ...base, alreadyClaimed: true },
    ]) {
      const outcome = judgeReferral(bad);
      expect(outcome.days).toBe(0);
      expect(outcome.referrerDays).toBe(0);
    }
  });
});
