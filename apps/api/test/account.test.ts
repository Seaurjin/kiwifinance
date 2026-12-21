/**
 * The plan, where it is actually enforced.
 *
 * The point of these tests is that none of this is decided in the app. The
 * API is a public HTTP surface with an MCP server attached, and Pro exists so
 * that people call it directly — so every limit has to hold against a caller
 * holding a valid token and no client at all.
 *
 * The other half is what a plan may never do: lock somebody out of their own
 * ledger. A lapsed subscription falls back to free limits, and export keeps
 * working on every plan.
 */

import { createLocalVerifier } from '@kiwi/auth';
import { TRIAL_DAYS, entitlementOf, trialEndingAt } from '@kiwi/pricing';
import { LedgerStore, seedDemo } from '@kiwi/store';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.ts';

const TODAY = '2026-12-20';
const DAVE = 'local:dave:write';
const SECRET = 'a-webhook-secret-nobody-can-guess';

let app: FastifyInstance;
let store: LedgerStore;
let previous: string | undefined;

beforeEach(async () => {
  previous = process.env['REVENUECAT_WEBHOOK_SECRET'];
  store = LedgerStore.open(':memory:');
  seedDemo(store, TODAY, { ownerId: 'dave' });
  app = buildServer({ store, today: () => TODAY, verifier: createLocalVerifier() });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  if (previous === undefined) delete process.env['REVENUECAT_WEBHOOK_SECRET'];
  else process.env['REVENUECAT_WEBHOOK_SECRET'] = previous;
});

const account = () =>
  app.inject({ method: 'GET', url: '/api/account', headers: { authorization: `Bearer ${DAVE}` } });

describe('GET /api/account', () => {
  it('needs a token', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/account' })).statusCode).toBe(401);
  });

  it('starts everyone on free, with the free limits', async () => {
    const body = (await account()).json();
    expect(body.plan).toBe('free');
    expect(body.limits.aiCapturesPerMonth).toBe(30);
    expect(body.limits.mcp).toBe(false);
    expect(body.onTrial).toBe(false);
  });

  it('serves the price list, so the paywall is not a second copy of it', async () => {
    const body = (await account()).json();
    const plus = body.plans.find((plan: { id: string }) => plan.id === 'plus');
    expect(plus.yearly.amountMinor).toBe(5_999);
    expect(body.foundingYear.amountMinor).toBe(4_499);
    expect(body.trialDays).toBe(TRIAL_DAYS);
  });

  it('reports what is left rather than making the client work it out', async () => {
    const body = (await account()).json();
    expect(body.usage).toMatchObject({ aiCapturesThisMonth: 0, aiCapturesRemaining: 30 });
  });
});

describe('POST /api/account/trial', () => {
  const start = () =>
    app.inject({
      method: 'POST',
      url: '/api/account/trial',
      headers: { authorization: `Bearer ${DAVE}` },
    });

  it('grants the trial plan', async () => {
    const body = (await start()).json();
    expect(body.started).toBe(true);
    expect(body.entitlement.plan).toBe('plus');
    expect(body.entitlement.onTrial).toBe(true);
  });

  it('gives the same trial back rather than a fresh fourteen days', async () => {
    // A reinstall, a second device and a double tap all arrive here.
    const first = (await start()).json();
    const second = (await start()).json();
    expect(second.started).toBe(false);
    expect(second.trialEndsAt).toBe(first.trialEndsAt);
  });

  it('shows up on the account afterwards', async () => {
    await start();
    const body = (await account()).json();
    expect(body.plan).toBe('plus');
    expect(body.limits.aiCapturesPerMonth).toBeNull();
  });
});

describe('POST /api/billing/webhook', () => {
  const send = (body: unknown, authorization?: string) =>
    app.inject({
      method: 'POST',
      url: '/api/billing/webhook',
      payload: body as object,
      ...(authorization === undefined ? {} : { headers: { authorization } }),
    });

  const purchase = (entitlements: string[], expiresAt: string) => ({
    event: {
      type: 'INITIAL_PURCHASE',
      app_user_id: 'dave',
      entitlement_ids: entitlements,
      expiration_at_ms: Date.parse(expiresAt),
      period_type: 'NORMAL',
    },
  });

  it('is shut, not open, when no secret is configured', async () => {
    // Open by default here would mean anybody could grant themselves Pro with
    // one request, which is the whole reason the app is never asked.
    delete process.env['REVENUECAT_WEBHOOK_SECRET'];
    const response = await send(purchase(['pro'], '2027-12-20T00:00:00.000Z'));
    expect(response.statusCode).toBe(503);
    expect((await account()).json().plan).toBe('free');
  });

  it('refuses the wrong secret', async () => {
    process.env['REVENUECAT_WEBHOOK_SECRET'] = SECRET;
    const response = await send(purchase(['pro'], '2027-12-20T00:00:00.000Z'), 'Bearer wrong');
    expect(response.statusCode).toBe(401);
    expect((await account()).json().plan).toBe('free');
  });

  it('applies a purchase', async () => {
    process.env['REVENUECAT_WEBHOOK_SECRET'] = SECRET;
    const response = await send(
      purchase(['pro'], '2027-12-20T00:00:00.000Z'),
      `Bearer ${SECRET}`,
    );
    expect(response.json()).toMatchObject({ ok: true, applied: true });
    const body = (await account()).json();
    expect(body.plan).toBe('pro');
    expect(body.limits.mcp).toBe(true);
  });

  it('acknowledges an event it does not act on, so it is not retried forever', async () => {
    process.env['REVENUECAT_WEBHOOK_SECRET'] = SECRET;
    const response = await send(
      { event: { type: 'TEST', app_user_id: 'dave', entitlement_ids: [] } },
      `Bearer ${SECRET}`,
    );
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ applied: false });
  });

  it('rejects a body it cannot read', async () => {
    process.env['REVENUECAT_WEBHOOK_SECRET'] = SECRET;
    const response = await send({ event: { type: 'RENEWAL' } }, `Bearer ${SECRET}`);
    expect(response.statusCode).toBe(400);
  });

  it('falls back to free limits when a subscription lapses, without locking the ledger', async () => {
    process.env['REVENUECAT_WEBHOOK_SECRET'] = SECRET;
    await send(purchase(['pro'], '2027-12-20T00:00:00.000Z'), `Bearer ${SECRET}`);
    await send(
      {
        event: {
          type: 'EXPIRATION',
          app_user_id: 'dave',
          entitlement_ids: [],
          expiration_at_ms: Date.parse('2026-12-01T00:00:00.000Z'),
          period_type: 'NORMAL',
        },
      },
      `Bearer ${SECRET}`,
    );

    const body = (await account()).json();
    expect(body.plan).toBe('free');
    expect(body.lapsed).toBe(true);

    // The books are still theirs. This is the assertion that matters most in
    // the file: a plan decides how much new work Kiwi does for someone, never
    // whether they can read or export what they already put in.
    const ledgerId = store.listLedgers('dave')[0]!.id;
    const exported = await app.inject({
      method: 'GET',
      url: `/api/ledgers/${ledgerId}/export.csv`,
      headers: { authorization: `Bearer ${DAVE}` },
    });
    expect(exported.statusCode).toBe(200);
  });
});

describe('the capture allowance', () => {
  it('does not count a capture the parser read', async () => {
    // Nothing was paid for, and the parser is not what the plan sells. The
    // router also falls back to it when the spend ceiling says no, and
    // charging the user for the operator's cost control would be backwards.
    const ledgerId = store.listLedgers('dave')[0]!.id;
    for (let index = 0; index < 3; index += 1) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/ledgers/${ledgerId}/capture/extract`,
        headers: { authorization: `Bearer ${DAVE}` },
        payload: { text: 'coffee 4.50' },
      });
      expect(response.statusCode).toBe(200);
    }
    expect((await account()).json().usage.aiCapturesThisMonth).toBe(0);
  });

  it('refuses with 402 once a free month of model captures is spent', async () => {
    // 402, not 403: the caller is who they say they are and the request was
    // understood — there is a plan in the way. A client can tell those apart
    // without reading the message.
    for (let index = 0; index < 30; index += 1) {
      store.recordAiUsage({
        userId: 'dave',
        task: 'extract',
        provider: 'google',
        model: 'gemini-3.7-flash',
        costUsd: 0.0004,
      });
    }

    const paywalled = buildServer({
      store,
      today: () => TODAY,
      verifier: createLocalVerifier(),
      geminiApiKey: 'a-key-that-is-never-called',
      // The model is never reached: the allowance is checked first.
      fetch: (() => {
        throw new Error('the model must not be called once the allowance is spent');
      }) as unknown as typeof fetch,
    });
    await paywalled.ready();

    const ledgerId = store.listLedgers('dave')[0]!.id;
    const response = await paywalled.inject({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/capture/extract`,
      headers: { authorization: `Bearer ${DAVE}` },
      payload: { text: 'coffee 4.50' },
    });

    expect(response.statusCode).toBe(402);
    expect(response.json().message).toContain('30');
    await paywalled.close();
  });

  it('lets a subscriber past the same wall', async () => {
    for (let index = 0; index < 30; index += 1) {
      store.recordAiUsage({
        userId: 'dave',
        task: 'extract',
        provider: 'google',
        model: 'gemini-3.7-flash',
        costUsd: 0.0004,
      });
    }
    store.saveSubscription('dave', {
      plan: 'plus',
      expiresAt: '2027-12-20T00:00:00.000Z',
      trialEndsAt: null,
    });

    const body = (await account()).json();
    expect(body.plan).toBe('plus');
    expect(body.usage.aiCapturesRemaining).toBeNull();
  });
});

describe('the stored subscription', () => {
  it('reads a plan this build does not know about as free, rather than failing', async () => {
    // A row written by a newer deploy must not take the API down.
    store.saveSubscription('dave', {
      plan: 'enterprise',
      expiresAt: '2027-12-20T00:00:00.000Z',
      trialEndsAt: null,
    });
    expect(store.getSubscription('dave').plan).toBe('free');
    expect((await account()).statusCode).toBe(200);
  });

  it('agrees with the pricing package about the same row', async () => {
    const endsAt = trialEndingAt('2026-12-20T00:00:00.000Z');
    store.saveSubscription('dave', { plan: 'free', expiresAt: null, trialEndsAt: endsAt });

    const direct = entitlementOf(store.getSubscription('dave'), '2026-12-21T00:00:00.000Z');
    const served = (await account()).json();
    expect(served.plan).toBe(direct.plan);
    expect(served.limits).toEqual(direct.limits);
  });
});
