/**
 * A month to whoever brought a paying customer.
 *
 * Three things here are the reason the file exists, and each is a way the
 * reward could be quietly wrong rather than visibly broken.
 *
 * A processor redelivers webhooks — out of order, days late, more than once.
 * If a redelivery pays out again, the referrer is granted a year nobody
 * earned, and nothing in the product says so.
 *
 * A referrer who is themselves subscribed cannot be handed trial days: trial
 * time underneath a live subscription expires in calendar time while the
 * subscription covers everything it grants, so the gift would evaporate and
 * the only sign would be a support message months later. The days are held
 * and spent at the first moment they are worth something.
 *
 * And a reward with no ceiling, driven by an inbound webhook, is a number
 * nobody is watching.
 */

import { createLocalVerifier } from '@kiwi/auth';
import {
  GIVE_A_MONTH_DAYS,
  GIVE_A_MONTH_MAX_DAYS,
  REFERRAL_DAYS,
  type StripeConfig,
} from '@kiwi/pricing';
import { LedgerStore } from '@kiwi/store';
import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.ts';

const TODAY = '2026-12-21';
const SECRET = 'whsec_test';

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

const headers = (who: string) => ({ authorization: `Bearer local:${who}:write` });

const account = async (who: string) =>
  (await app.inject({ method: 'GET', url: '/api/account', headers: headers(who) })).json();

function deliver(event: unknown) {
  const payload = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', SECRET)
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

const checkoutEvent = (customer: string, userId: string) => ({
  id: `evt_checkout_${customer}`,
  type: 'checkout.session.completed',
  data: { object: { customer, status: 'complete', client_reference_id: userId } },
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

/** Sam joins on Dave's code, then pays. */
async function samJoinsAndPays(over: Record<string, unknown> = {}): Promise<void> {
  const code = (await account('dave')).referral.code;
  await app.inject({
    method: 'POST',
    url: '/api/account/referral',
    headers: headers('sam'),
    payload: { code },
  });
  await deliver(checkoutEvent('cus_sam', 'sam'));
  await deliver(subscriptionEvent('cus_sam', over));
}

describe('when a referred friend pays', () => {
  it('grants the referrer a month, held until it is worth something', async () => {
    await samJoinsAndPays();

    const dave = await account('dave');
    expect(dave.referral.payingFriends).toBe(1);
    expect(dave.referral.monthDays).toBe(GIVE_A_MONTH_DAYS);
  });

  it('spends it straight away when the referrer is not subscribed', async () => {
    const before = await account('dave');
    const trialBefore = before.trialDaysLeft;

    await samJoinsAndPays();

    const after = await account('dave');
    // The sign-up claim gave Dave 14 days; the payment adds 30 more.
    expect(after.trialDaysLeft).toBe(trialBefore + 14 + GIVE_A_MONTH_DAYS);
    expect(after.referral.heldDays).toBe(0);
  });

  it('grants nothing for a trial, only for a real payment', async () => {
    await samJoinsAndPays({ status: 'trialing' });

    const dave = await account('dave');
    expect(dave.referral.payingFriends).toBe(0);
    expect(dave.referral.heldDays).toBe(0);
  });
});

describe('a redelivered webhook', () => {
  it('pays out once however many times the event arrives', async () => {
    await samJoinsAndPays();
    const once = (await account('dave')).trialDaysLeft;

    for (let index = 0; index < 5; index += 1) {
      await deliver(subscriptionEvent('cus_sam'));
    }

    expect((await account('dave')).referral.payingFriends).toBe(1);
    expect((await account('dave')).trialDaysLeft).toBe(once);
  });

  it('pays out once across a renewal a year later', async () => {
    await samJoinsAndPays();
    const once = (await account('dave')).trialDaysLeft;

    // A renewal is the same subscription, active again, further out.
    await deliver(subscriptionEvent('cus_sam', { current_period_end: 1_900_000_000 }));

    expect((await account('dave')).referral.payingFriends).toBe(1);
    expect((await account('dave')).trialDaysLeft).toBe(once);
  });
});

describe('a referrer who is themselves subscribed', () => {
  it('holds the days rather than letting them expire under the subscription', async () => {
    // Dave buys first.
    await deliver(checkoutEvent('cus_dave', 'dave'));
    await deliver(subscriptionEvent('cus_dave'));
    expect((await account('dave')).plan).toBe('plus');

    await samJoinsAndPays();

    const dave = await account('dave');
    // Both rewards are held: 14 for the sign-up and 30 for the payment.
    // Before this, the 14 were handed to him as trial days that expired
    // unnoticed underneath the subscription he was paying for.
    expect(dave.referral.heldDays).toBe(REFERRAL_DAYS + GIVE_A_MONTH_DAYS);
    // Still on the paid plan, not switched onto a trial.
    expect(dave.plan).toBe('plus');
    expect(dave.onTrial).toBe(false);
  });

  it('spends them at the first read after the subscription stops covering them', async () => {
    await deliver(checkoutEvent('cus_dave', 'dave'));
    await deliver(subscriptionEvent('cus_dave'));
    await samJoinsAndPays();
    expect((await account('dave')).referral.heldDays).toBe(REFERRAL_DAYS + GIVE_A_MONTH_DAYS);

    // The subscription lapses: the store stops renewing and the period ends.
    const lapsed = store.getSubscription('dave');
    store.saveSubscription('dave', { ...lapsed, expiresAt: '2026-11-01T00:00:00.000Z' });

    const dave = await account('dave');
    expect(dave.referral.heldDays).toBe(0);
    expect(dave.onTrial).toBe(true);
    // The whole balance at once, starting today rather than from a lapse in
    // the past: nothing is granted that has already gone by.
    expect(dave.trialDaysLeft).toBe(REFERRAL_DAYS + GIVE_A_MONTH_DAYS);
  });

  it('spends them exactly once, however many times the account is read', async () => {
    await deliver(checkoutEvent('cus_dave', 'dave'));
    await deliver(subscriptionEvent('cus_dave'));
    await samJoinsAndPays();

    const lapsed = store.getSubscription('dave');
    store.saveSubscription('dave', { ...lapsed, expiresAt: '2026-11-01T00:00:00.000Z' });

    const first = (await account('dave')).trialDaysLeft;
    for (let index = 0; index < 5; index += 1) {
      expect((await account('dave')).trialDaysLeft).toBe(first);
    }
    expect((await account('dave')).referral.heldDays).toBe(0);
  });
});

describe('what it refuses', () => {
  it('grants nothing when the payer came in on no code at all', async () => {
    await deliver(checkoutEvent('cus_sam', 'sam'));
    await deliver(subscriptionEvent('cus_sam'));

    expect((await account('dave')).referral.payingFriends).toBe(0);
    expect((await account('sam')).referral.payingFriends).toBe(0);
  });

  it('grants nothing to somebody who claimed a code that no longer belongs to anyone', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/account/referral',
      headers: headers('sam'),
      payload: { code: 'NOSUCH12' },
    });
    await deliver(checkoutEvent('cus_sam', 'sam'));
    await deliver(subscriptionEvent('cus_sam'));

    expect((await account('sam')).referral.heldDays).toBe(0);
  });

  it('stops at the twelve-month ceiling', async () => {
    const code = (await account('dave')).referral.code;

    // Thirteen friends, each claiming and then paying.
    for (let index = 0; index < 13; index += 1) {
      const who = `friend${index}`;
      await app.inject({
        method: 'POST',
        url: '/api/account/referral',
        headers: headers(who),
        payload: { code },
      });
      await deliver(checkoutEvent(`cus_${who}`, who));
      await deliver(subscriptionEvent(`cus_${who}`));
    }

    // Twelve paid out; the thirteenth found the cap and recorded nothing.
    expect((await account('dave')).referral.payingFriends).toBe(12);
    expect((await account('dave')).referral.monthMaxDays).toBe(GIVE_A_MONTH_MAX_DAYS);
  });
});

describe('deleting an account', () => {
  it('takes the unspent credit with it', async () => {
    await deliver(checkoutEvent('cus_dave', 'dave'));
    await deliver(subscriptionEvent('cus_dave'));
    await samJoinsAndPays();
    expect((await account('dave')).referral.heldDays).toBeGreaterThan(0);

    store.deleteEverythingOwnedBy('dave');

    expect(store.referralCredit('dave')).toEqual({ granted: 0, spent: 0 });
    expect(store.countReferralPayouts('dave')).toBe(0);
  });

  it('leaves the row that says their payment already paid somebody out', async () => {
    await samJoinsAndPays();
    store.deleteEverythingOwnedBy('sam');

    // Dave is not granted a second month by a redelivered event for a payer
    // who no longer exists.
    const before = store.referralCredit('dave').granted;
    await deliver(subscriptionEvent('cus_sam'));
    expect(store.referralCredit('dave').granted).toBe(before);
  });
});

describe('the sign-up reward, for a referrer who is already paying', () => {
  it('holds their fourteen days instead of letting them expire unnoticed', async () => {
    // Dave subscribes, then invites Sam. Sam has not paid; this is the older
    // +14-day reward on its own.
    await deliver(checkoutEvent('cus_dave', 'dave'));
    await deliver(subscriptionEvent('cus_dave'));

    const code = (await account('dave')).referral.code;
    await app.inject({
      method: 'POST',
      url: '/api/account/referral',
      headers: headers('sam'),
      payload: { code },
    });

    const dave = await account('dave');
    expect(dave.referral.heldDays).toBe(REFERRAL_DAYS);
    expect(dave.plan).toBe('plus');
    expect(dave.onTrial).toBe(false);
  });

  it('tells a claimant who is already paying that the days are waiting', async () => {
    await deliver(checkoutEvent('cus_sam', 'sam'));
    await deliver(subscriptionEvent('cus_sam'));

    const code = (await account('dave')).referral.code;
    const claim = await app.inject({
      method: 'POST',
      url: '/api/account/referral',
      headers: headers('sam'),
      payload: { code },
    });

    expect(claim.json().held).toBe(true);
    expect(claim.json().message).toMatch(/start when your subscription ends/);
    expect((await account('sam')).referral.heldDays).toBe(REFERRAL_DAYS);
  });

  it('still applies them straight away to somebody who is not paying', async () => {
    const code = (await account('dave')).referral.code;
    const claim = await app.inject({
      method: 'POST',
      url: '/api/account/referral',
      headers: headers('sam'),
      payload: { code },
    });

    expect(claim.json().held).toBe(false);
    expect(claim.json().message).toMatch(/added to your trial/);
    expect((await account('sam')).referral.heldDays).toBe(0);
    expect((await account('sam')).trialDaysLeft).toBe(REFERRAL_DAYS);
  });
});
