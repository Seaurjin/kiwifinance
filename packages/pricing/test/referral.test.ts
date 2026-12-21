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
  GIVE_A_MONTH_DAYS,
  GIVE_A_MONTH_MAX_DAYS,
  NO_CREDIT,
  creditBalance,
  creditToSpend,
  giveAMonthDaysEarned,
  judgePaidReferral,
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

// ---------------------------------------------------------------------------
// The second reward: a month when the friend actually pays
// ---------------------------------------------------------------------------

describe('giveAMonthDaysEarned', () => {
  it('is thirty days a paying friend', () => {
    expect(giveAMonthDaysEarned(0)).toBe(0);
    expect(giveAMonthDaysEarned(1)).toBe(GIVE_A_MONTH_DAYS);
    expect(giveAMonthDaysEarned(3)).toBe(3 * GIVE_A_MONTH_DAYS);
  });

  it('stops at twelve months however many friends pay', () => {
    expect(giveAMonthDaysEarned(12)).toBe(GIVE_A_MONTH_MAX_DAYS);
    expect(giveAMonthDaysEarned(500)).toBe(GIVE_A_MONTH_MAX_DAYS);
  });

  it('treats a negative count as none rather than as a debt', () => {
    expect(giveAMonthDaysEarned(-4)).toBe(0);
  });

  it('is a flat thirty rather than a calendar month', () => {
    // "A month" meaning 28 days in February costs more in support replies
    // than the three days are worth.
    expect(GIVE_A_MONTH_DAYS).toBe(30);
  });
});

describe('judgePaidReferral', () => {
  const base = {
    payer: 'sam',
    referrer: 'dave',
    alreadyPaidOut: false,
    referrerDaysSoFar: 0,
  };

  it('grants a month when a referred friend pays', () => {
    expect(judgePaidReferral(base)).toEqual({ ok: true, days: GIVE_A_MONTH_DAYS });
  });

  it('grants nothing when nobody referred them', () => {
    expect(judgePaidReferral({ ...base, referrer: null })).toMatchObject({
      ok: false,
      days: 0,
      why: 'no-referrer',
    });
  });

  it('grants nothing for paying on your own code', () => {
    expect(judgePaidReferral({ ...base, referrer: 'sam' })).toMatchObject({
      ok: false,
      days: 0,
      why: 'your-own-code',
    });
  });

  it('grants nothing twice for the same payer', () => {
    expect(judgePaidReferral({ ...base, alreadyPaidOut: true })).toMatchObject({
      ok: false,
      days: 0,
      why: 'already-paid-out',
    });
  });

  it('grants nothing past the cap', () => {
    expect(
      judgePaidReferral({ ...base, referrerDaysSoFar: GIVE_A_MONTH_MAX_DAYS }),
    ).toMatchObject({ ok: false, days: 0, why: 'at-the-cap' });
  });

  it('never overshoots the cap on the grant that straddles it', () => {
    const outcome = judgePaidReferral({
      ...base,
      referrerDaysSoFar: GIVE_A_MONTH_MAX_DAYS - 10,
    });
    expect(outcome).toEqual({ ok: true, days: 10 });
  });
});

describe('held credit', () => {
  const paying = {
    plan: 'plus' as const,
    expiresAt: '2027-01-20T00:00:00.000Z',
    trialEndsAt: null,
  };
  const nowIso = '2026-12-21T00:00:00.000Z';

  it('is granted minus spent, never negative', () => {
    expect(creditBalance({ granted: 60, spent: 30 })).toBe(30);
    expect(creditBalance(NO_CREDIT)).toBe(0);
    expect(creditBalance({ granted: 10, spent: 99 })).toBe(0);
  });

  it('holds days while a subscription is covering the account', () => {
    expect(
      creditToSpend({ credit: { granted: 30, spent: 0 }, subscription: paying, nowIso }),
    ).toBe(0);
  });

  it('holds them through the store grace period too', () => {
    // A card being retried is not a lapse, and spending the gift there would
    // burn it on days the subscription still covers.
    const retrying = { ...paying, expiresAt: '2026-12-01T00:00:00.000Z', inGracePeriod: true };
    expect(
      creditToSpend({ credit: { granted: 30, spent: 0 }, subscription: retrying, nowIso }),
    ).toBe(0);
  });

  it('spends the whole balance the moment nothing is covering the account', () => {
    expect(
      creditToSpend({ credit: { granted: 90, spent: 30 }, subscription: NO_SUBSCRIPTION, nowIso }),
    ).toBe(60);
  });

  it('spends them once a paid plan has lapsed', () => {
    const lapsed = { ...paying, expiresAt: '2026-11-01T00:00:00.000Z' };
    expect(
      creditToSpend({ credit: { granted: 30, spent: 0 }, subscription: lapsed, nowIso }),
    ).toBe(30);
  });

  it('spends nothing when there is nothing to spend', () => {
    expect(creditToSpend({ credit: NO_CREDIT, subscription: NO_SUBSCRIPTION, nowIso })).toBe(0);
  });

  it('turns into trial time that starts from today, not from a lapse in the past', () => {
    const lapsed = { ...paying, expiresAt: '2026-11-01T00:00:00.000Z' };
    const days = creditToSpend({ credit: { granted: 30, spent: 0 }, subscription: lapsed, nowIso });
    const after = extendTrial(lapsed, days, nowIso);
    expect(after.trialEndsAt).toBe('2027-01-20T00:00:00.000Z');
    expect(entitlementOf(after, nowIso).onTrial).toBe(true);
    expect(entitlementOf(after, nowIso).trialDaysLeft).toBe(30);
  });
});
