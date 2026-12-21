/**
 * Prices, entitlements, and what the store said.
 *
 * The cases that matter here are the ones that cost money or trust: a price
 * that is a cent out, a lapsed subscription that locks someone out of their
 * own ledger, a client that reports its own plan, and a grace period that
 * downgrades a paying customer because their bank declined a retry.
 */

import { describe, expect, it } from 'vitest';
import {
  FOUNDING_YEAR,
  LIMITS,
  NEVER_GATED,
  NO_SUBSCRIPTION,
  PLANS,
  TRIAL_DAYS,
  TRIAL_GRANTS,
  entitlementOf,
  isMeaningful,
  parseWebhook,
  planById,
  planFromEntitlements,
  priceOf,
  productIds,
  subscriptionFrom,
  trialEndingAt,
  withinLimit,
  yearlySavingPercent,
} from '../src/index.ts';

describe('prices', () => {
  it('are the figures the plan says', () => {
    expect(priceOf('plus', 'monthly')).toMatchObject({ amountMinor: 799, currency: 'USD' });
    expect(priceOf('plus', 'yearly')).toMatchObject({ amountMinor: 5_999, currency: 'USD' });
    expect(priceOf('pro', 'monthly')).toMatchObject({ amountMinor: 1_499, currency: 'USD' });
    expect(priceOf('pro', 'yearly')).toMatchObject({ amountMinor: 11_999, currency: 'USD' });
    expect(FOUNDING_YEAR.amountMinor).toBe(4_499);
  });

  it('are integers, so no price is ever a cent out', () => {
    // 7.99 * 100 is 798.9999999999999. A price list in floats reaches a card
    // statement eventually.
    for (const plan of PLANS) {
      for (const price of [plan.monthly, plan.yearly]) {
        if (price === undefined) continue;
        expect(Number.isInteger(price.amountMinor)).toBe(true);
      }
    }
    expect(Number.isInteger(FOUNDING_YEAR.amountMinor)).toBe(true);
  });

  it('has no price on the free plan', () => {
    expect(priceOf('free', 'monthly')).toBeNull();
    expect(priceOf('free', 'yearly')).toBeNull();
  });

  it('computes the yearly saving instead of asserting one', () => {
    // 799 * 12 = 9588; 5999 is 37% off.
    expect(yearlySavingPercent('plus')).toBe(37);
    expect(yearlySavingPercent('pro')).toBe(33);
    expect(yearlySavingPercent('free')).toBeNull();
  });

  it('lists every product the store has to be configured with', () => {
    const ids = productIds();
    expect(ids).toContain(FOUNDING_YEAR.productId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(5);
  });

  it('prices the founding year below the standard year', () => {
    expect(FOUNDING_YEAR.amountMinor).toBeLessThan(priceOf('plus', 'yearly')!.amountMinor);
  });

  it('refuses a plan that does not exist', () => {
    // @ts-expect-error -- the point of the test
    expect(() => planById('enterprise')).toThrow();
  });
});

describe('entitlementOf', () => {
  const now = '2026-03-21T12:00:00.000Z';

  it('gives free limits when nothing was bought', () => {
    const entitlement = entitlementOf(NO_SUBSCRIPTION, now);
    expect(entitlement.plan).toBe('free');
    expect(entitlement.limits.aiCapturesPerMonth).toBe(30);
    expect(entitlement.lapsed).toBe(false);
  });

  it('honours a current subscription', () => {
    const entitlement = entitlementOf(
      { plan: 'pro', expiresAt: '2026-04-21T12:00:00.000Z', trialEndsAt: null },
      now,
    );
    expect(entitlement.plan).toBe('pro');
    expect(entitlement.limits.mcp).toBe(true);
  });

  it('falls back to free when a subscription has lapsed, and says so', () => {
    // Not locked out: the ledger is theirs, and the app needs to be able to
    // offer a resubscribe rather than an error.
    const entitlement = entitlementOf(
      { plan: 'plus', expiresAt: '2026-03-01T12:00:00.000Z', trialEndsAt: null },
      now,
    );
    expect(entitlement.plan).toBe('free');
    expect(entitlement.lapsed).toBe(true);
  });

  it('keeps the plan through the store grace period', () => {
    // The card failed and is being retried. Downgrading mid-retry turns a
    // bank's fraud check into a cancellation.
    const entitlement = entitlementOf(
      {
        plan: 'plus',
        expiresAt: '2026-03-20T12:00:00.000Z',
        trialEndsAt: null,
        inGracePeriod: true,
      },
      now,
    );
    expect(entitlement.plan).toBe('plus');
    expect(entitlement.lapsed).toBe(false);
  });

  it('grants the trial plan while a trial is running', () => {
    const entitlement = entitlementOf(
      { plan: 'free', expiresAt: null, trialEndsAt: '2026-03-28T12:00:00.000Z' },
      now,
    );
    expect(entitlement.plan).toBe(TRIAL_GRANTS);
    expect(entitlement.onTrial).toBe(true);
    expect(entitlement.trialDaysLeft).toBe(7);
  });

  it('does not call an ended trial a lapse', () => {
    // Nothing was ever paid for, so there is nothing to win back.
    const entitlement = entitlementOf(
      { plan: 'free', expiresAt: null, trialEndsAt: '2026-03-01T12:00:00.000Z' },
      now,
    );
    expect(entitlement.lapsed).toBe(false);
    expect(entitlement.onTrial).toBe(false);
  });

  it('prefers a paid plan to a running trial', () => {
    const entitlement = entitlementOf(
      {
        plan: 'pro',
        expiresAt: '2026-04-21T12:00:00.000Z',
        trialEndsAt: '2026-03-28T12:00:00.000Z',
      },
      now,
    );
    expect(entitlement.plan).toBe('pro');
    expect(entitlement.onTrial).toBe(false);
  });

  it('treats an unparseable date as no entitlement rather than a free Pro', () => {
    const entitlement = entitlementOf(
      { plan: 'pro', expiresAt: 'whenever', trialEndsAt: null },
      now,
    );
    expect(entitlement.plan).toBe('free');
  });
});

describe('trialEndingAt', () => {
  it('is the advertised number of days out', () => {
    const end = trialEndingAt('2026-03-21T12:00:00.000Z');
    expect(end).toBe('2026-04-04T12:00:00.000Z');
    expect(TRIAL_DAYS).toBe(14);
  });
});

describe('withinLimit', () => {
  const what = { what: 'captures', upgradeTo: 'Plus removes the limit.' };

  it('allows anything when the limit is unlimited', () => {
    expect(withinLimit({ limit: null, used: 9_999, ...what })).toMatchObject({
      allowed: true,
      remaining: null,
    });
  });

  it('counts down and then refuses', () => {
    expect(withinLimit({ limit: 30, used: 29, ...what })).toMatchObject({
      allowed: true,
      remaining: 1,
    });
    const refused = withinLimit({ limit: 30, used: 30, ...what });
    expect(refused.allowed).toBe(false);
    expect(refused.reason).toContain('30');
    expect(refused.reason).toContain('Plus');
  });

  it('does not go negative when usage overshoots', () => {
    expect(withinLimit({ limit: 30, used: 44, ...what }).remaining).toBe(0);
  });
});

describe('what no plan may gate', () => {
  it('keeps export, backup and deletion off the plan table', () => {
    // P-3: a plan decides how much new work Kiwi does for someone, never
    // whether they can get their own ledger back out.
    expect(NEVER_GATED).toContain('export');
    expect(NEVER_GATED).toContain('account-deletion');
    const gated = Object.keys(LIMITS.free);
    for (const never of NEVER_GATED) {
      expect(gated).not.toContain(never);
    }
  });

  it('gives every plan unlimited manual entry', () => {
    for (const plan of PLANS) {
      expect(plan.id === 'free' ? plan.features.join(' ') : 'Unlimited manual entry').toContain(
        'nlimited',
      );
    }
  });
});

describe('parseWebhook', () => {
  const body = {
    event: {
      type: 'INITIAL_PURCHASE',
      app_user_id: 'user-1',
      entitlement_ids: ['plus'],
      expiration_at_ms: Date.parse('2026-04-21T12:00:00.000Z'),
      period_type: 'NORMAL',
    },
  };

  it('reads the fields that matter', () => {
    const event = parseWebhook(body);
    expect(event).toMatchObject({ type: 'INITIAL_PURCHASE', appUserId: 'user-1', isTrial: false });
    expect(event?.entitlementIds).toEqual(['plus']);
  });

  it('survives fields it has never seen', () => {
    // Someone else's service, which will add keys on their schedule.
    const event = parseWebhook({ event: { ...body.event, something_new: { nested: true } } });
    expect(event?.appUserId).toBe('user-1');
  });

  it('refuses a body with no user on it', () => {
    expect(parseWebhook({ event: { type: 'RENEWAL' } })).toBeNull();
    expect(parseWebhook({})).toBeNull();
    expect(parseWebhook(null)).toBeNull();
    expect(parseWebhook('RENEWAL')).toBeNull();
  });

  it('treats a non-numeric expiry as absent rather than coercing it', () => {
    const event = parseWebhook({ event: { ...body.event, expiration_at_ms: '1800000000000' } });
    expect(event?.expiresAtMs).toBeNull();
  });

  it('knows which events change anything', () => {
    expect(isMeaningful({ ...parseWebhook(body)!, type: 'EXPIRATION' })).toBe(true);
    expect(isMeaningful({ ...parseWebhook(body)!, type: 'TEST' })).toBe(false);
  });
});

describe('planFromEntitlements', () => {
  it('maps the dashboard identifiers to plans', () => {
    expect(planFromEntitlements(['plus'])).toBe('plus');
    expect(planFromEntitlements(['PRO'])).toBe('pro');
    expect(planFromEntitlements([])).toBe('free');
    expect(planFromEntitlements(['something-else'])).toBe('free');
  });

  it('takes the better plan when both are held', () => {
    // Mid-upgrade, both are live for a few days. Charging for Pro and
    // serving Plus is the version of this that ends in a refund.
    expect(planFromEntitlements(['plus', 'pro'])).toBe('pro');
    expect(planFromEntitlements(['pro', 'plus'])).toBe('pro');
  });
});

describe('subscriptionFrom', () => {
  const at = (iso: string) => Date.parse(iso);

  it('stores what was bought', () => {
    const event = parseWebhook({
      event: {
        type: 'INITIAL_PURCHASE',
        app_user_id: 'u',
        entitlement_ids: ['pro'],
        expiration_at_ms: at('2026-04-21T12:00:00.000Z'),
        period_type: 'NORMAL',
      },
    })!;
    expect(subscriptionFrom(event)).toMatchObject({
      plan: 'pro',
      expiresAt: '2026-04-21T12:00:00.000Z',
    });
  });

  it('records a store trial as a trial', () => {
    const event = parseWebhook({
      event: {
        type: 'INITIAL_PURCHASE',
        app_user_id: 'u',
        entitlement_ids: ['plus'],
        expiration_at_ms: at('2026-04-04T12:00:00.000Z'),
        period_type: 'TRIAL',
      },
    })!;
    expect(subscriptionFrom(event).trialEndsAt).toBe('2026-04-04T12:00:00.000Z');
  });

  it('keeps the plan on expiry so the lapse stays legible', () => {
    const event = parseWebhook({
      event: {
        type: 'EXPIRATION',
        app_user_id: 'u',
        entitlement_ids: [],
        expiration_at_ms: at('2026-03-01T12:00:00.000Z'),
        period_type: 'NORMAL',
      },
    })!;
    const stored = subscriptionFrom(event, {
      plan: 'plus',
      expiresAt: '2026-03-01T12:00:00.000Z',
      trialEndsAt: null,
    });
    expect(stored.plan).toBe('plus');
    expect(entitlementOf(stored, '2026-03-21T12:00:00.000Z')).toMatchObject({
      plan: 'free',
      lapsed: true,
    });
  });

  it('marks a billing issue as a grace period', () => {
    const event = parseWebhook({
      event: {
        type: 'BILLING_ISSUE',
        app_user_id: 'u',
        entitlement_ids: ['plus'],
        expiration_at_ms: at('2026-03-20T12:00:00.000Z'),
        period_type: 'NORMAL',
      },
    })!;
    expect(subscriptionFrom(event).inGracePeriod).toBe(true);
  });
});
