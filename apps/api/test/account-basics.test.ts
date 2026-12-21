/**
 * Onboarding, and leaving.
 *
 * Two of these matter more than the rest. The base currency may only change
 * while there is nothing to restate, because every stored figure carries the
 * rate it was converted at — changing it afterwards gives a ledger that
 * misstates its own totals and says nothing. And deletion has to actually
 * delete, including the rows that are about the person rather than the books.
 */

import { createLocalVerifier } from '@kiwi/auth';
import { LedgerStore } from '@kiwi/store';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.ts';

const TODAY = '2026-12-20';
const DAVE = 'local:dave:write';
const auth = { authorization: `Bearer ${DAVE}` };

let app: FastifyInstance;
let store: LedgerStore;

/** A brand-new account: the first ledger is created on first read. */
async function firstLedgerId(): Promise<string> {
  const response = await app.inject({ method: 'GET', url: '/api/ledgers', headers: auth });
  return response.json().ledgers[0].id;
}

beforeEach(async () => {
  store = LedgerStore.open(':memory:');
  app = buildServer({ store, today: () => TODAY, verifier: createLocalVerifier() });
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

const onboard = (body: unknown) =>
  app.inject({ method: 'POST', url: '/api/account/onboarding', headers: auth, payload: body as object });

describe('choosing a base currency at sign-up', () => {
  it('needs a token', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/account/onboarding',
      payload: { baseCurrency: 'GBP' },
    });
    expect(response.statusCode).toBe(401);
  });

  it('sets the currency on the ledger just created', async () => {
    const ledgerId = await firstLedgerId();
    expect(store.getLedger(ledgerId)!.baseCurrency).toBe('USD');

    const response = await onboard({ baseCurrency: 'gbp' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ baseCurrency: 'GBP' });
    expect(store.getLedger(ledgerId)!.baseCurrency).toBe('GBP');
  });

  it('brings the accounts with it rather than leaving them in the old currency', async () => {
    const ledgerId = await firstLedgerId();
    await onboard({ baseCurrency: 'AUD' });
    for (const account of store.listAccounts(ledgerId)) {
      expect(account.currency).toBe('AUD');
    }
  });

  it('refuses something that is not a currency', async () => {
    await firstLedgerId();
    const response = await onboard({ baseCurrency: 'DOLLARS' });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: 'invalid_currency' });
  });

  it('refuses once there is anything to restate, and says what is in the way', async () => {
    // The assertion this file exists for. Every transaction stores the rate
    // it was converted at and the figure that came out; changing the base
    // currency afterwards leaves those denominated in the old one while every
    // report labels them with the new.
    const ledgerId = await firstLedgerId();
    const accountId = store.listAccounts(ledgerId)[0]!.id;
    const categoryId = store.listCategories(ledgerId)[0]!.id;

    await app.inject({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/transactions`,
      headers: auth,
      payload: {
        accountId,
        categoryId,
        kind: 'expense',
        amountMinor: -1_250,
        currency: 'USD',
        date: TODAY,
        merchantName: 'A shop',
      },
    });

    const response = await onboard({ baseCurrency: 'GBP' });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: 'ledger_not_empty', transactions: 1 });
    expect(store.getLedger(ledgerId)!.baseCurrency).toBe('USD');
  });
});

describe('how did you find Kiwi', () => {
  it('records the answer', async () => {
    await firstLedgerId();
    const response = await onboard({ heardFrom: 'reddit' });
    expect(response.json()).toMatchObject({ heardFrom: 'reddit' });
    expect(store.onboardingAnswers('heard_from')).toEqual([{ answer: 'reddit', count: 1 }]);
  });

  it('counts a changed mind once, not twice', async () => {
    await firstLedgerId();
    await onboard({ heardFrom: 'reddit' });
    await onboard({ heardFrom: 'a friend' });
    expect(store.onboardingAnswers('heard_from')).toEqual([{ answer: 'a friend', count: 1 }]);
  });

  it('rejects an over-long answer rather than storing a trimmed one', async () => {
    // A truncated answer passes every check and means nothing: a row of noise
    // rather than a row that was refused.
    await firstLedgerId();
    await onboard({ heardFrom: 'x'.repeat(500) });
    expect(store.onboardingAnswers('heard_from')).toEqual([]);
  });

  it('lets someone skip the whole thing and still have a ledger', async () => {
    const ledgerId = await firstLedgerId();
    const response = await onboard({});
    expect(response.statusCode).toBe(200);
    expect(store.getLedger(ledgerId)).not.toBeNull();
  });

  it('takes both answers in one request', async () => {
    await firstLedgerId();
    const response = await onboard({ baseCurrency: 'SGD', heardFrom: 'the App Store' });
    expect(response.json()).toMatchObject({ baseCurrency: 'SGD', heardFrom: 'the App Store' });
  });
});

describe('DELETE /api/account', () => {
  const remove = (body: unknown) =>
    app.inject({ method: 'DELETE', url: '/api/account', headers: auth, payload: body as object });

  it('needs a token', async () => {
    const response = await app.inject({
      method: 'DELETE',
      url: '/api/account',
      payload: { confirm: 'delete my account' },
    });
    expect(response.statusCode).toBe(401);
  });

  it('refuses without the confirmation', async () => {
    const ledgerId = await firstLedgerId();
    const response = await remove({});
    expect(response.statusCode).toBe(400);
    expect(store.getLedger(ledgerId)).not.toBeNull();
  });

  it('refuses a confirmation that is nearly right', async () => {
    await firstLedgerId();
    expect((await remove({ confirm: 'DELETE MY ACCOUNT' })).statusCode).toBe(400);
    expect((await remove({ confirm: 'yes' })).statusCode).toBe(400);
  });

  it('deletes the ledger and everything in it', async () => {
    const ledgerId = await firstLedgerId();
    const accountId = store.listAccounts(ledgerId)[0]!.id;
    const categoryId = store.listCategories(ledgerId)[0]!.id;
    await app.inject({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/transactions`,
      headers: auth,
      payload: {
        accountId,
        categoryId,
        kind: 'expense',
        amountMinor: -1_250,
        currency: 'USD',
        date: TODAY,
        merchantName: 'A shop',
      },
    });

    const response = await remove({ confirm: 'delete my account' });

    expect(response.statusCode).toBe(200);
    expect(response.json().deleted).toMatchObject({ ledgers: 1, transactions: 1 });
    expect(store.listLedgers('dave')).toEqual([]);
    expect(store.getLedger(ledgerId)).toBeNull();
    expect(store.listTransactions(ledgerId)).toEqual([]);
  });

  it('forgets what is about the person as well as what is about the books', async () => {
    await firstLedgerId();
    await onboard({ heardFrom: 'reddit' });
    store.saveSubscription('dave', {
      plan: 'plus',
      expiresAt: '2027-12-20T00:00:00.000Z',
      trialEndsAt: null,
    });
    store.recordAiUsage({
      userId: 'dave',
      task: 'extract',
      provider: 'google',
      model: 'gemini-3.7-flash',
      costUsd: 0.0004,
    });

    await remove({ confirm: 'delete my account' });

    expect(store.getSubscription('dave').plan).toBe('free');
    expect(store.modelCapturesThisMonth('dave', '2026-12')).toBe(0);
    expect(store.onboardingAnswers('heard_from')).toEqual([]);
  });

  it('leaves another account untouched', async () => {
    await firstLedgerId();
    const otherAuth = { authorization: 'Bearer local:ming:write' };
    const other = await app.inject({ method: 'GET', url: '/api/ledgers', headers: otherAuth });
    const otherLedger = other.json().ledgers[0].id;

    await remove({ confirm: 'delete my account' });

    expect(store.getLedger(otherLedger)).not.toBeNull();
    expect(store.listLedgers('ming')).toHaveLength(1);
  });

  it('says the sign-in itself is not ours to delete', async () => {
    // The identity lives in Supabase, which this service has no admin
    // credential for. Implying everything is gone would be a lie the user
    // only discovers when they sign in again.
    await firstLedgerId();
    const response = await remove({ confirm: 'delete my account' });
    expect(response.json().signInRemains).toBe(true);
    expect(response.json().message).toMatch(/identity provider/i);
  });

  it('gives the next request a fresh, empty ledger rather than an error', async () => {
    await firstLedgerId();
    await remove({ confirm: 'delete my account' });

    const again = await app.inject({ method: 'GET', url: '/api/ledgers', headers: auth });
    expect(again.statusCode).toBe(200);
    expect(again.json().ledgers).toHaveLength(1);
    expect(store.listTransactions(again.json().ledgers[0].id)).toEqual([]);
  });
});
