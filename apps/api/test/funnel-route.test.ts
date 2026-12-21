/**
 * The funnel, end to end.
 *
 * The point of these is that the steps are recorded where the thing actually
 * happens. A funnel assembled from guesses in one place is a funnel that
 * quietly disagrees with the product, and nobody notices because the numbers
 * still look like numbers.
 */

import { createLocalVerifier } from '@kiwi/auth';
import { LedgerStore } from '@kiwi/store';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.ts';

const TODAY = '2026-12-21';
const ADMIN = 'admin-secret';
const dave = { authorization: 'Bearer local:dave:write' };

let app: FastifyInstance;
let store: LedgerStore;

beforeEach(async () => {
  process.env['KIWI_ADMIN_TOKEN'] = ADMIN;
  store = LedgerStore.open(':memory:');
  app = buildServer({ store, today: () => TODAY, verifier: createLocalVerifier() });
  await app.ready();
});

afterEach(async () => {
  delete process.env['KIWI_ADMIN_TOKEN'];
  await app.close();
});

const report = (token = ADMIN) =>
  app.inject({
    method: 'GET',
    url: '/api/admin/funnel',
    headers: { authorization: `Bearer ${token}` },
  });

async function ledgerAndAccount(): Promise<{ ledgerId: string; accountId: string }> {
  const ledgers = await app.inject({ method: 'GET', url: '/api/ledgers', headers: dave });
  const ledgerId = ledgers.json().ledgers[0].id;
  const overview = await app.inject({
    method: 'GET',
    url: `/api/ledgers/${ledgerId}`,
    headers: dave,
  });
  return { ledgerId, accountId: overview.json().accounts[0].id };
}

describe('the admin secret', () => {
  it('shuts the route when it is not set', async () => {
    delete process.env['KIWI_ADMIN_TOKEN'];
    expect((await report()).statusCode).toBe(503);
  });

  it('refuses the wrong token', async () => {
    expect((await report('nope')).statusCode).toBe(401);
  });

  it('refuses a user token, however valid', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/admin/funnel',
      headers: dave,
    });
    expect(response.statusCode).toBe(401);
  });

  it('is not the backup token', async () => {
    // Different powers. The backup token reads every row in the database;
    // somebody who should see conversion rates should not need that.
    process.env['KIWI_BACKUP_TOKEN'] = 'backup-secret';
    expect((await report('backup-secret')).statusCode).toBe(401);
    delete process.env['KIWI_BACKUP_TOKEN'];
  });
});

describe('the steps, recorded where they happen', () => {
  it('starts empty', async () => {
    const rows = (await report()).json().funnel;
    expect(rows).toHaveLength(4);
    expect(rows.every((row: { count: number }) => row.count === 0)).toBe(true);
  });

  it('counts a sign-up when an account first asks for anything', async () => {
    await app.inject({ method: 'GET', url: '/api/account', headers: dave });
    const rows = (await report()).json().funnel;
    expect(rows[0]).toMatchObject({ step: 'signed_up', count: 1 });
  });

  it('counts one sign-up however many times they come back', async () => {
    // A milestone, not a counter. Overwriting it on every request would turn
    // this into a last-seen list, which is a different and more intrusive
    // thing than a funnel.
    for (let i = 0; i < 5; i += 1) {
      await app.inject({ method: 'GET', url: '/api/account', headers: dave });
    }
    expect((await report()).json().funnel[0].count).toBe(1);
  });

  it('counts a first capture when a transaction is written', async () => {
    const { ledgerId, accountId } = await ledgerAndAccount();
    await app.inject({ method: 'GET', url: '/api/account', headers: dave });

    await app.inject({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/transactions`,
      headers: dave,
      payload: {
        accountId,
        kind: 'expense',
        date: TODAY,
        amountMinor: -1250,
        currency: 'USD',
      },
    });

    const rows = (await report()).json().funnel;
    expect(rows[1]).toMatchObject({ step: 'first_capture', count: 1, ofPrevious: 1 });
  });

  it('counts a trial when one starts', async () => {
    await app.inject({ method: 'POST', url: '/api/account/trial', headers: dave });
    expect((await report()).json().funnel[2].count).toBe(1);
  });

  it('counts a trial that started from a referral too', async () => {
    // Counting only the paywall would make the referral scheme look like it
    // did nothing.
    const sam = { authorization: 'Bearer local:sam:write' };
    const samsAccount = await app.inject({ method: 'GET', url: '/api/account', headers: sam });
    await app.inject({
      method: 'POST',
      url: '/api/account/referral',
      headers: dave,
      payload: { code: samsAccount.json().referral.code },
    });

    expect((await report()).json().funnel[2].count).toBe(1);
  });

  it('counts a purchase, and not a store trial', async () => {
    process.env['REVENUECAT_WEBHOOK_SECRET'] = 'rc-secret';
    const deliver = (periodType: string) =>
      app.inject({
        method: 'POST',
        url: '/api/billing/webhook',
        headers: { authorization: 'Bearer rc-secret' },
        payload: {
          event: {
            type: 'INITIAL_PURCHASE',
            app_user_id: 'dave',
            entitlement_ids: ['plus'],
            expiration_at_ms: Date.parse('2027-06-01T00:00:00Z'),
            period_type: periodType,
          },
        },
      });

    await deliver('TRIAL');
    expect((await report()).json().funnel[3].count).toBe(0);

    await deliver('NORMAL');
    expect((await report()).json().funnel[3].count).toBe(1);
    delete process.env['REVENUECAT_WEBHOOK_SECRET'];
  });
});

describe('what the report says', () => {
  it('holds no identifier of any kind', async () => {
    const { ledgerId, accountId } = await ledgerAndAccount();
    await app.inject({ method: 'GET', url: '/api/account', headers: dave });
    await app.inject({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/transactions`,
      headers: dave,
      payload: { accountId, kind: 'expense', date: TODAY, amountMinor: -1, currency: 'USD' },
    });
    await app.inject({
      method: 'POST',
      url: '/api/waitlist',
      payload: { email: 'someone@example.com', source: 'ai-receipt-scanner' },
    });

    const body = (await report()).payload;
    expect(body).not.toContain('dave');
    expect(body).not.toContain('someone@example.com');
    expect(body).not.toContain(ledgerId);
  });

  it('reports time to first capture in days, and null when nobody has', async () => {
    const empty = (await report()).json();
    expect(empty.daysToFirstCapture).toEqual({ median: null, accounts: 0 });
  });

  it('folds a one-off answer out of the heard-from tally', async () => {
    // Pasted into a message, this report must not name the one person who
    // wrote something unusual.
    await app.inject({
      method: 'POST',
      url: '/api/account/onboarding',
      headers: dave,
      payload: { heardFrom: 'my neighbour Pat told me' },
    });

    const body = (await report()).payload;
    expect(body).not.toContain('Pat');
    expect((await report()).json().heardFrom).toEqual([
      { label: 'other', count: 1, share: 1 },
    ]);
  });

  it('breaks the waitlist down by the page people joined from', async () => {
    for (let i = 0; i < 3; i += 1) {
      await app.inject({
        method: 'POST',
        url: '/api/waitlist',
        payload: { email: `person${i}@example.com`, source: 'ai-receipt-scanner' },
      });
    }

    const waitlist = (await report()).json().waitlist;
    expect(waitlist.total).toBe(3);
    expect(waitlist.bySource).toEqual([
      { label: 'ai-receipt-scanner', count: 3, share: 1 },
    ]);
  });

  it('goes with the account when it is deleted', async () => {
    await app.inject({ method: 'GET', url: '/api/account', headers: dave });
    expect((await report()).json().funnel[0].count).toBe(1);

    await app.inject({
      method: 'DELETE',
      url: '/api/account',
      headers: dave,
      payload: { confirm: 'delete my account' },
    });

    expect((await report()).json().funnel[0].count).toBe(0);
  });
});
