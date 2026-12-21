/**
 * Buying on the web, and claiming a code.
 *
 * Two behaviours here are the reason the file exists. The webhook must refuse
 * everything when it is not configured, because an open billing endpoint is a
 * free Pro subscription for whoever finds it. And the two Stripe events must
 * work in either order, because Stripe does not promise one and a purchase
 * lost to an ordering assumption is a purchase somebody paid for.
 */

import { createLocalVerifier } from '@kiwi/auth';
import type { StripeConfig } from '@kiwi/pricing';
import { REFERRAL_DAYS, REFERRAL_MAX_DAYS } from '@kiwi/pricing';
import { LedgerStore } from '@kiwi/store';
import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.ts';

const TODAY = '2026-12-21';
const SECRET = 'whsec_test';
const dave = { authorization: 'Bearer local:dave:write' };
const sam = { authorization: 'Bearer local:sam:write' };

const STRIPE: StripeConfig = {
  links: { 'plus-yearly': 'https://buy.stripe.com/test_plus_yearly' },
  plans: { price_plus: 'plus', price_pro: 'pro' },
};

let app: FastifyInstance;
let store: LedgerStore;

beforeEach(async () => {
  process.env['STRIPE_WEBHOOK_SECRET'] = SECRET;
  store = LedgerStore.open(':memory:');
  app = buildServer({
    store,
    today: () => TODAY,
    verifier: createLocalVerifier(),
    stripe: STRIPE,
  });
  await app.ready();
});

afterEach(async () => {
  delete process.env['STRIPE_WEBHOOK_SECRET'];
  await app.close();
});

/** Posts an event the way Stripe would, signed over the exact bytes sent. */
function deliver(event: unknown, over: { secret?: string; timestamp?: number } = {}) {
  const payload = JSON.stringify(event);
  const timestamp = over.timestamp ?? Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', over.secret ?? SECRET)
    .update(`${timestamp}.${payload}`)
    .digest('hex');

  return app.inject({
    method: 'POST',
    url: '/api/billing/stripe',
    headers: {
      'content-type': 'application/json',
      'stripe-signature': `t=${timestamp},v1=${signature}`,
    },
    payload,
  });
}

const checkoutEvent = (customer: string, userId: string | null) => ({
  id: `evt_checkout_${customer}`,
  type: 'checkout.session.completed',
  data: {
    object: {
      customer,
      status: 'complete',
      ...(userId === null ? {} : { client_reference_id: userId }),
    },
  },
});

const subscriptionEvent = (customer: string, over: Record<string, unknown> = {}) => ({
  id: `evt_sub_${customer}`,
  type: 'customer.subscription.updated',
  data: {
    object: {
      customer,
      status: 'active',
      current_period_end: 1_800_000_000,
      items: { data: [{ price: { id: 'price_plus' } }] },
      ...over,
    },
  },
});

describe('where to buy', () => {
  it('hands back a link with the account id on it', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/billing/checkout?plan=plus&cadence=yearly',
      headers: dave,
    });

    expect(response.statusCode).toBe(200);
    const url = new URL(response.json().url);
    expect(url.origin).toBe('https://buy.stripe.com');
    expect(url.searchParams.get('client_reference_id')).toBe('dave');
  });

  it('needs a token, like everything else that knows who you are', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/billing/checkout' });
    expect(response.statusCode).toBe(401);
  });

  it('says the shop is shut rather than that the plan does not exist', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/billing/checkout?plan=pro&cadence=monthly',
      headers: dave,
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error).toBe('web_checkout_unavailable');
    expect(response.json().available).toEqual(['plus-yearly']);
  });
});

describe('the webhook, unconfigured', () => {
  it('refuses every caller when no secret is set', async () => {
    // The one that matters. Defaulting to open means anybody who finds the
    // route grants themselves Pro with one request.
    delete process.env['STRIPE_WEBHOOK_SECRET'];
    const response = await deliver(checkoutEvent('cus_1', 'dave'));
    expect(response.statusCode).toBe(503);
    expect(store.userForBillingCustomer('stripe', 'cus_1')).toBeNull();
  });
});

describe('the webhook, signed', () => {
  it('rejects a forged signature', async () => {
    const response = await deliver(checkoutEvent('cus_1', 'dave'), { secret: 'whsec_wrong' });
    expect(response.statusCode).toBe(401);
    expect(store.userForBillingCustomer('stripe', 'cus_1')).toBeNull();
  });

  it('rejects an old delivery replayed', async () => {
    const response = await deliver(checkoutEvent('cus_1', 'dave'), {
      timestamp: Math.floor(Date.now() / 1000) - 4000,
    });
    expect(response.statusCode).toBe(401);
  });

  it('rejects a body changed after signing', async () => {
    const payload = JSON.stringify(checkoutEvent('cus_1', 'dave'));
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', SECRET).update(`${timestamp}.${payload}`).digest('hex');

    const response = await app.inject({
      method: 'POST',
      url: '/api/billing/stripe',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': `t=${timestamp},v1=${signature}`,
      },
      // Same event, different bytes — which is exactly what a parse and
      // re-serialise would produce, and why the route reads the raw body.
      payload: payload.replace('"dave"', '"sam"'),
    });

    expect(response.statusCode).toBe(401);
  });
});

describe('a purchase, in either order', () => {
  it('links the customer, then applies the subscription', async () => {
    expect((await deliver(checkoutEvent('cus_1', 'dave'))).statusCode).toBe(200);
    expect((await deliver(subscriptionEvent('cus_1'))).statusCode).toBe(200);

    expect(store.getSubscription('dave').plan).toBe('plus');
    const account = await app.inject({ method: 'GET', url: '/api/account', headers: dave });
    expect(account.json().plan).toBe('plus');
  });

  it('asks Stripe to retry when the subscription arrives first', async () => {
    // Stripe does not promise an order. A 200 here would acknowledge and lose
    // a purchase; a 409 is retried with backoff, by which time the checkout
    // event has landed.
    const early = await deliver(subscriptionEvent('cus_2'));
    expect(early.statusCode).toBe(409);
    expect(store.getSubscription('sam').plan).toBe('free');

    await deliver(checkoutEvent('cus_2', 'sam'));
    expect((await deliver(subscriptionEvent('cus_2'))).statusCode).toBe(200);
    expect(store.getSubscription('sam').plan).toBe('plus');
  });

  it('records a checkout opened without an id, and credits nobody', async () => {
    // Somebody who found the bare Payment Link. There is no account to find.
    const response = await deliver(checkoutEvent('cus_3', null));
    expect(response.statusCode).toBe(200);
    expect(response.json().applied).toBe(false);
    expect(store.userForBillingCustomer('stripe', 'cus_3')).toBeNull();
  });

  it('acknowledges an event it does not act on, so Stripe stops sending it', async () => {
    const response = await deliver({
      id: 'evt_invoice',
      type: 'invoice.paid',
      data: { object: { customer: 'cus_1' } },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().applied).toBe(false);
  });

  it('unlocks what the plan unlocks, server-side', async () => {
    await deliver(checkoutEvent('cus_1', 'dave'));
    await deliver(subscriptionEvent('cus_1', { items: { data: [{ price: { id: 'price_pro' } }] } }));

    const account = await app.inject({ method: 'GET', url: '/api/account', headers: dave });
    expect(account.json().plan).toBe('pro');
    expect(account.json().limits.mcp).toBe(true);
  });
});

describe('referral codes', () => {
  const claim = (headers: Record<string, string>, code: string) =>
    app.inject({ method: 'POST', url: '/api/account/referral', headers, payload: { code } });

  async function codeOf(headers: Record<string, string>): Promise<string> {
    const account = await app.inject({ method: 'GET', url: '/api/account', headers });
    return account.json().referral.code;
  }

  it('gives everybody a code, and the same one twice', async () => {
    const first = await codeOf(dave);
    expect(first).toMatch(/^[A-Z0-9]{8}$/);
    expect(await codeOf(dave)).toBe(first);
  });

  it('never collides with a waitlist code', async () => {
    // One pool across both tables: a code somebody types must not mean two
    // different things depending on which route reads it.
    const joined = await app.inject({
      method: 'POST',
      url: '/api/waitlist',
      payload: { email: 'someone@example.com' },
    });
    expect(await codeOf(dave)).not.toBe(joined.json().code);
  });

  it('pays both sides', async () => {
    const samsCode = await codeOf(sam);
    const response = await claim(dave, samsCode);

    expect(response.statusCode).toBe(200);
    expect(response.json().days).toBe(REFERRAL_DAYS);
    expect(store.getSubscription('dave').trialEndsAt).not.toBeNull();
    expect(store.getSubscription('sam').trialEndsAt).not.toBeNull();
  });

  it('is case-insensitive, because the code is read off a screen', async () => {
    const samsCode = await codeOf(sam);
    expect((await claim(dave, samsCode.toLowerCase())).statusCode).toBe(200);
  });

  it('refuses your own code', async () => {
    const own = await codeOf(dave);
    const response = await claim(dave, own);
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('your-own-code');
  });

  it('refuses a code that does not exist', async () => {
    expect((await claim(dave, 'NOPE2468')).json().error).toBe('unknown-code');
  });

  it('refuses a second claim', async () => {
    const samsCode = await codeOf(sam);
    await claim(dave, samsCode);
    const second = await claim(dave, samsCode);
    expect(second.statusCode).toBe(400);
    expect(second.json().error).toBe('already-claimed');
  });

  it('does not stack days by claiming twice', async () => {
    const samsCode = await codeOf(sam);
    await claim(dave, samsCode);
    const after = store.getSubscription('dave').trialEndsAt;
    await claim(dave, samsCode);
    expect(store.getSubscription('dave').trialEndsAt).toBe(after);
  });

  it('reports the count and what it has earned', async () => {
    const samsCode = await codeOf(sam);
    await claim(dave, samsCode);

    const account = await app.inject({ method: 'GET', url: '/api/account', headers: sam });
    expect(account.json().referral).toMatchObject({
      claims: 1,
      daysEarned: REFERRAL_DAYS,
      maxDays: REFERRAL_MAX_DAYS,
      claimed: false,
    });
  });

  it('says whether this account has used one', async () => {
    await claim(dave, await codeOf(sam));
    const account = await app.inject({ method: 'GET', url: '/api/account', headers: dave });
    expect(account.json().referral.claimed).toBe(true);
  });

  it('needs a token', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/account/referral',
      payload: { code: 'ABCD1234' },
    });
    expect(response.statusCode).toBe(401);
  });

  it('goes with the account when it is deleted', async () => {
    const code = await codeOf(dave);
    await app.inject({
      method: 'DELETE',
      url: '/api/account',
      headers: dave,
      payload: { confirm: 'delete my account' },
    });
    expect(store.userForReferralCode(code)).toBeNull();
  });
});
