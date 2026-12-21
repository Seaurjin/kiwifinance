/**
 * Reading Stripe, and proving it was Stripe.
 *
 * The signature tests are the ones that matter: everything else here is
 * mapping, and a mapping bug shows up as a wrong plan. A verification bug
 * shows up as anybody on the internet holding Pro.
 */

import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_STRIPE_CONFIG,
  NO_SUBSCRIPTION,
  checkoutUrl,
  isMeaningfulStripeEvent,
  parseStripeEvent,
  stripeConfigFromEnv,
  subscriptionFromStripe,
  webPlansAvailable,
  type StripeConfig,
} from '../src/index.ts';
import {
  DEFAULT_TOLERANCE_SECONDS,
  parseSignatureHeader,
  verifyStripeSignature,
} from '../src/stripe-verify.ts';

const CONFIG: StripeConfig = {
  links: {
    'plus-monthly': 'https://buy.stripe.com/test_plus_monthly',
    'plus-yearly': 'https://buy.stripe.com/test_plus_yearly',
  },
  plans: { price_plus: 'plus', price_pro: 'pro' },
};

describe('configuration', () => {
  it('reads links and prices out of the environment', () => {
    const config = stripeConfigFromEnv({
      STRIPE_LINK_PLUS_MONTHLY: 'https://buy.stripe.com/a',
      STRIPE_PRICE_PLUS_MONTHLY: 'price_1',
      STRIPE_PRICE_PRO_YEARLY: 'price_2',
    });
    expect(config.links['plus-monthly']).toBe('https://buy.stripe.com/a');
    expect(config.plans['price_1']).toBe('plus');
    expect(config.plans['price_2']).toBe('pro');
  });

  it('ignores a link that is not https', () => {
    // A link is a redirect target. One that came from a mistyped variable
    // should be absent rather than sent to somebody.
    const config = stripeConfigFromEnv({ STRIPE_LINK_PLUS_MONTHLY: 'buy.stripe.com/a' });
    expect(config.links['plus-monthly']).toBeUndefined();
  });

  it('is empty when nothing is set, which is how the repository ships', () => {
    expect(stripeConfigFromEnv({})).toEqual(EMPTY_STRIPE_CONFIG);
    expect(webPlansAvailable(EMPTY_STRIPE_CONFIG)).toEqual([]);
  });
});

describe('checkoutUrl', () => {
  it('appends the account id and nothing else', () => {
    const url = new URL(checkoutUrl(CONFIG, 'plus', 'monthly', 'user-1')!);
    expect(url.searchParams.get('client_reference_id')).toBe('user-1');
    // It travels through a URL, a dashboard and somebody else's logs.
    expect([...url.searchParams.keys()]).toEqual(['client_reference_id']);
  });

  it('is null for a plan with no link, rather than a URL that 404s', () => {
    expect(checkoutUrl(CONFIG, 'pro', 'monthly', 'user-1')).toBeNull();
  });

  it('escapes an id that would otherwise break the query string', () => {
    const url = checkoutUrl(CONFIG, 'plus', 'yearly', 'a b&c=d')!;
    expect(url).not.toContain('a b&c=d');
    expect(new URL(url).searchParams.get('client_reference_id')).toBe('a b&c=d');
  });
});

describe('parseStripeEvent', () => {
  const checkout = {
    id: 'evt_1',
    type: 'checkout.session.completed',
    data: { object: { customer: 'cus_1', client_reference_id: 'user-1', status: 'complete' } },
  };

  it('reads a completed checkout', () => {
    const event = parseStripeEvent(checkout)!;
    expect(event.kind).toBe('checkout-completed');
    expect(event.customerId).toBe('cus_1');
    expect(event.userId).toBe('user-1');
  });

  it('reads a customer that arrived expanded rather than as an id', () => {
    // Which one you get depends on dashboard settings nobody here controls.
    const event = parseStripeEvent({
      ...checkout,
      data: { object: { ...checkout.data.object, customer: { id: 'cus_2', object: 'customer' } } },
    })!;
    expect(event.customerId).toBe('cus_2');
  });

  it('reads a subscription, with its price and period end', () => {
    const event = parseStripeEvent({
      id: 'evt_2',
      type: 'customer.subscription.updated',
      data: {
        object: {
          customer: 'cus_1',
          status: 'active',
          current_period_end: 1_800_000_000,
          items: { data: [{ price: { id: 'price_plus' } }] },
        },
      },
    })!;
    expect(event.kind).toBe('subscription-changed');
    expect(event.priceId).toBe('price_plus');
    expect(event.periodEndSeconds).toBe(1_800_000_000);
  });

  it('never reports a client_reference_id off a subscription event', () => {
    // Stripe does not put one there. Reading a field that only appears if
    // somebody forged it would be a way to claim a stranger's account.
    const event = parseStripeEvent({
      id: 'evt_3',
      type: 'customer.subscription.updated',
      data: { object: { customer: 'cus_1', client_reference_id: 'somebody-else' } },
    })!;
    expect(event.userId).toBeNull();
  });

  it('survives fields it has never seen', () => {
    const event = parseStripeEvent({ ...checkout, livemode: true, future_field: { a: 1 } });
    expect(event).not.toBeNull();
  });

  it('returns null for something that is not an event', () => {
    for (const body of [null, 'a string', 42, {}, { type: 'x' }, { id: 'e', type: 't' }]) {
      expect(parseStripeEvent(body)).toBeNull();
    }
  });

  it('calls an unrelated event other, so it is acknowledged and dropped', () => {
    const event = parseStripeEvent({
      id: 'evt_4',
      type: 'invoice.paid',
      data: { object: { customer: 'cus_1' } },
    })!;
    expect(event.kind).toBe('other');
    expect(isMeaningfulStripeEvent(event)).toBe(false);
  });
});

describe('subscriptionFromStripe', () => {
  const event = (over: Record<string, unknown> = {}) =>
    parseStripeEvent({
      id: 'evt',
      type: 'customer.subscription.updated',
      data: {
        object: {
          customer: 'cus_1',
          status: 'active',
          current_period_end: 1_800_000_000,
          items: { data: [{ price: { id: 'price_plus' } }] },
          ...over,
        },
      },
    })!;

  it('maps a price to a plan and an expiry', () => {
    const subscription = subscriptionFromStripe(event(), CONFIG);
    expect(subscription.plan).toBe('plus');
    expect(subscription.expiresAt).toBe(new Date(1_800_000_000_000).toISOString());
  });

  it('marks a failing card as grace rather than lapsed', () => {
    // Stripe is still retrying. Taking the plan away now would lock somebody
    // out over a card that is about to go through.
    expect(subscriptionFromStripe(event({ status: 'past_due' }), CONFIG).inGracePeriod).toBe(true);
  });

  it('keeps the plan when a subscription is cancelled, so the lapse is legible', () => {
    const cancelled = parseStripeEvent({
      id: 'evt',
      type: 'customer.subscription.deleted',
      data: { object: { customer: 'cus_1', status: 'canceled', current_period_end: 1_800_000_000 } },
    })!;
    const subscription = subscriptionFromStripe(cancelled, CONFIG, {
      plan: 'plus',
      expiresAt: null,
      trialEndsAt: null,
    });
    expect(subscription.plan).toBe('plus');
    expect(subscription.expiresAt).not.toBeNull();
  });

  it('does not downgrade a paying customer over a price it has not heard of', () => {
    // A price id missing from the configuration means the dashboard is ahead
    // of the deploy. Quietly dropping somebody to free on the strength of
    // that is the wrong way to be wrong.
    const subscription = subscriptionFromStripe(
      event({ items: { data: [{ price: { id: 'price_brand_new' } }] } }),
      CONFIG,
      { plan: 'pro', expiresAt: null, trialEndsAt: null },
    );
    expect(subscription.plan).toBe('pro');
  });

  it('records a store trial as a trial', () => {
    const subscription = subscriptionFromStripe(event({ status: 'trialing' }), CONFIG);
    expect(subscription.trialEndsAt).toBe(subscription.expiresAt);
  });

  it('leaves a free account free when nothing resolves', () => {
    expect(subscriptionFromStripe(event({ items: {} }), EMPTY_STRIPE_CONFIG, NO_SUBSCRIPTION).plan).toBe(
      'free',
    );
  });
});

describe('verifyStripeSignature', () => {
  const SECRET = 'whsec_test';
  const BODY = '{"id":"evt_1","type":"checkout.session.completed"}';
  const NOW = 1_700_000_000;

  const sign = (body: string, timestamp: number, secret = SECRET) =>
    `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

  it('accepts a genuine delivery', () => {
    expect(verifyStripeSignature(BODY, sign(BODY, NOW), SECRET, { nowSeconds: NOW })).toEqual({
      ok: true,
    });
  });

  it('rejects a body that was changed after signing', () => {
    const header = sign(BODY, NOW);
    const tampered = BODY.replace('evt_1', 'evt_2');
    expect(verifyStripeSignature(tampered, header, SECRET, { nowSeconds: NOW }).ok).toBe(false);
  });

  it('rejects a signature made with another secret', () => {
    const header = sign(BODY, NOW, 'whsec_someone_else');
    expect(verifyStripeSignature(BODY, header, SECRET, { nowSeconds: NOW }).ok).toBe(false);
  });

  it('rejects an old delivery replayed', () => {
    // The signature is genuine; that is the point. Without the timestamp
    // check, "this subscription is active" from three months ago verifies
    // forever.
    const old = NOW - DEFAULT_TOLERANCE_SECONDS - 1;
    const result = verifyStripeSignature(BODY, sign(BODY, old), SECRET, { nowSeconds: NOW });
    expect(result).toMatchObject({ ok: false, why: 'the signature is outside the tolerance window' });
  });

  it('rejects a timestamp from the future by the same margin', () => {
    const ahead = NOW + DEFAULT_TOLERANCE_SECONDS + 1;
    expect(verifyStripeSignature(BODY, sign(BODY, ahead), SECRET, { nowSeconds: NOW }).ok).toBe(
      false,
    );
  });

  it('accepts any of several signatures, so a secret can be rotated', () => {
    // During a rollover Stripe sends one v1 per active secret. Accepting only
    // the first breaks every delivery for the length of the rotation.
    const genuine = sign(BODY, NOW).split('v1=')[1]!;
    const header = `t=${NOW},v1=${'0'.repeat(64)},v1=${genuine}`;
    expect(verifyStripeSignature(BODY, header, SECRET, { nowSeconds: NOW }).ok).toBe(true);
  });

  it('refuses when no secret is configured', () => {
    // Belt and braces: the route refuses first. If it ever stopped doing so,
    // an empty secret must not verify an empty signature.
    expect(verifyStripeSignature(BODY, sign(BODY, NOW), '', { nowSeconds: NOW })).toMatchObject({
      ok: false,
    });
  });

  it('refuses a missing or malformed header rather than throwing', () => {
    for (const header of ['', 'nonsense', 't=abc,v1=x', `t=${NOW}`, 'v1=deadbeef']) {
      expect(verifyStripeSignature(BODY, header, SECRET, { nowSeconds: NOW }).ok).toBe(false);
    }
  });

  it('does not throw on a signature of the wrong length', () => {
    // timingSafeEqual throws on a length mismatch, which would turn a junk
    // request into a 500 and a log full of stack traces.
    expect(() =>
      verifyStripeSignature(BODY, `t=${NOW},v1=ab`, SECRET, { nowSeconds: NOW }),
    ).not.toThrow();
  });
});

describe('parseSignatureHeader', () => {
  it('reads the timestamp and every v1', () => {
    expect(parseSignatureHeader('t=1,v1=a,v0=ignored,v1=b')).toEqual({
      timestamp: 1,
      signatures: ['a', 'b'],
    });
  });

  it('tolerates spaces and unknown keys', () => {
    expect(parseSignatureHeader(' t=2 , v1=c , v9=d ')).toEqual({
      timestamp: 2,
      signatures: ['c'],
    });
  });
});
