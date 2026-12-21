/**
 * The shared trip card, end to end.
 *
 * This is the only route in the API a stranger may read, so the tests that
 * matter are about what it will not serve: a card beyond what its owner
 * turned on, a card that was revoked, a card belonging to somebody who
 * deleted their account, or anything at all about which ledger it came from.
 */

import { createLocalVerifier } from '@kiwi/auth';
import { LedgerStore } from '@kiwi/store';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.ts';

const TODAY = '2027-03-20';
const dave = { authorization: 'Bearer local:dave:write' };
const sam = { authorization: 'Bearer local:sam:write' };

let app: FastifyInstance;
let store: LedgerStore;
let ledgerId: string;

beforeEach(async () => {
  store = LedgerStore.open(':memory:');
  app = buildServer({
    store,
    today: () => TODAY,
    verifier: createLocalVerifier(),
    siteUrl: 'https://example.test',
  });
  await app.ready();

  const ledgers = await app.inject({ method: 'GET', url: '/api/ledgers', headers: dave });
  ledgerId = ledgers.json().ledgers[0].id;

  const overview = await app.inject({
    method: 'GET',
    url: `/api/ledgers/${ledgerId}`,
    headers: dave,
  });
  const accountId = overview.json().accounts[0].id;

  // Two days of a trip, so there is something to total.
  for (const [date, amount, merchant] of [
    ['2027-03-04', 15_000, 'Hoshinoya Kyoto'],
    ['2027-03-06', 4_200, 'Dr Lee Clinic'],
  ] as const) {
    await app.inject({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/transactions`,
      headers: dave,
      payload: {
        accountId,
        kind: 'expense',
        date,
        amountMinor: -amount,
        currency: 'USD',
        merchantName: merchant,
      },
    });
  }
});

afterEach(async () => {
  await app.close();
});

const TRIP = { name: 'Honeymoon with Sarah', from: '2027-03-03', to: '2027-03-11' };

const share = (body: Record<string, unknown> = {}) =>
  app.inject({
    method: 'POST',
    url: `/api/ledgers/${ledgerId}/trip/share`,
    headers: dave,
    payload: { ...TRIP, ...body },
  });

const read = (token: string) =>
  app.inject({ method: 'GET', url: `/api/shared/trip/${token}` });

describe('the owner s own view', () => {
  it('gets full detail, because withholding their own data from them is theatre', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/trip`,
      headers: dave,
      payload: TRIP,
    });

    expect(response.statusCode).toBe(200);
    const { report } = response.json();
    expect(report.title).toBe('Honeymoon with Sarah');
    expect(report.period).toEqual({ from: '2027-03-03', to: '2027-03-11' });
    expect(report.totalMinor).toBe(19_200);
    expect(report.days).toBe(9);
  });

  it('refuses somebody else s ledger as missing rather than forbidden', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/trip`,
      headers: sam,
      payload: TRIP,
    });
    expect(response.statusCode).toBe(404);
  });

  it('refuses a trip that is not two dates', async () => {
    for (const bad of [
      { from: 'March', to: '2027-03-11' },
      { from: '2027-03-11', to: '2027-03-03' },
      { from: '2027-03-03', to: '2029-03-03' },
      { name: '  ' },
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/ledgers/${ledgerId}/trip`,
        headers: dave,
        payload: { ...TRIP, ...bad },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe('invalid_trip');
    }
  });
});

describe('publishing a card', () => {
  it('returns a long, unguessable token rather than a short code', async () => {
    const response = await share();
    expect(response.statusCode).toBe(201);
    const { token } = response.json();
    // 24 random bytes, base64url.
    expect(token).toHaveLength(32);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('gives a different token every time', async () => {
    const tokens = new Set<string>();
    for (let index = 0; index < 5; index += 1) {
      tokens.add((await share()).json().token);
    }
    expect(tokens.size).toBe(5);
  });

  it('says in plain sentences what the card discloses', async () => {
    const response = await share({ show: { dates: true, title: true } });
    const { reveals } = response.json();
    expect(reveals.join(' ')).toContain('Honeymoon with Sarah');
    expect(reveals.join(' ')).toContain('home was empty');
  });

  it('reveals nothing when nothing was turned on', async () => {
    expect((await share()).json().reveals).toEqual([]);
  });

  it('needs a token, like everything else that knows whose ledger it is', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/trip/share`,
      payload: TRIP,
    });
    expect(response.statusCode).toBe(401);
  });
});

describe('the public card', () => {
  it('opens with no credential at all', async () => {
    const { token } = (await share()).json();
    const response = await read(token);
    expect(response.statusCode).toBe(200);
  });

  it('withholds everything the owner did not turn on', async () => {
    const { token } = (await share()).json();
    const body = (await read(token)).body;

    expect(body).not.toContain('Sarah');
    expect(body).not.toContain('2027-03-03');
    expect(body).not.toContain('Hoshinoya');
    expect(body).not.toContain('Dr Lee');
  });

  it('says nothing about which ledger or account it came from', async () => {
    const { token } = (await share()).json();
    const body = (await read(token)).body;

    expect(body).not.toContain(ledgerId);
    expect(body).not.toContain('dave');
    expect(body).not.toContain('ledgerId');
    expect(body).not.toContain('sourceTxnIds');
  });

  it('still carries the total and the day count, which are the point', async () => {
    const { token } = (await share()).json();
    const { report } = (await read(token)).json();
    expect(report.totalMinor).toBe(19_200);
    expect(report.days).toBe(9);
    expect(report.title).toBe('9 days away');
  });

  it('serves the image on the same token with .svg on the end', async () => {
    const { token } = (await share()).json();
    const response = await app.inject({ method: 'GET', url: `/api/shared/trip/${token}.svg` });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('image/svg+xml');
    expect(response.body).toMatch(/^<svg /);
    expect(response.body).not.toContain('Sarah');
  });

  it('is cached privately and briefly, so a revoke takes effect', async () => {
    const { token } = (await share()).json();
    const response = await read(token);
    expect(response.headers['cache-control']).toBe('private, max-age=60');
  });

  it('shows what the owner did turn on, and only that', async () => {
    const { token } = (await share({ show: { dates: true, categories: true } })).json();
    const { report } = (await read(token)).json();

    expect(report.period).toEqual({ from: '2027-03-03', to: '2027-03-11' });
    expect(report.categories.length).toBeGreaterThan(0);
    // Not turned on, so absent — not blanked out.
    expect(report.merchants).toEqual([]);
    expect(report.title).toBe('9 days away');
  });

  it('recomputes from the ledger, so a correction reaches a card already shared', async () => {
    const { token } = (await share()).json();
    expect((await read(token)).json().report.totalMinor).toBe(19_200);

    const overview = await app.inject({
      method: 'GET',
      url: `/api/ledgers/${ledgerId}`,
      headers: dave,
    });
    const accountId = overview.json().accounts[0].id;
    await app.inject({
      method: 'POST',
      url: `/api/ledgers/${ledgerId}/transactions`,
      headers: dave,
      payload: {
        accountId,
        kind: 'expense',
        date: '2027-03-07',
        amountMinor: -800,
        currency: 'USD',
        merchantName: 'Taxi',
      },
    });

    expect((await read(token)).json().report.totalMinor).toBe(20_000);
  });

  it('refuses an unknown token', async () => {
    expect((await read('nope')).statusCode).toBe(404);
    expect((await read('a'.repeat(32))).statusCode).toBe(404);
  });
});

describe('withdrawing a card', () => {
  it('stops it resolving', async () => {
    const { token } = (await share()).json();
    const revoked = await app.inject({
      method: 'DELETE',
      url: `/api/shared/trip/${token}`,
      headers: dave,
    });

    expect(revoked.statusCode).toBe(200);
    expect((await read(token)).statusCode).toBe(404);
  });

  it('reports a revoked card as absent, not as revoked', async () => {
    const { token } = (await share()).json();
    await app.inject({ method: 'DELETE', url: `/api/shared/trip/${token}`, headers: dave });

    // "This existed and was withdrawn" is a fact about the person who
    // withdrew it, offered to whoever still holds the URL.
    const body = (await read(token)).body;
    expect(body).not.toContain('revoked');
    expect(body).not.toContain('withdrawn');
  });

  it('cannot be done by somebody else', async () => {
    const { token } = (await share()).json();
    const attempt = await app.inject({
      method: 'DELETE',
      url: `/api/shared/trip/${token}`,
      headers: sam,
    });

    expect(attempt.statusCode).toBe(404);
    expect((await read(token)).statusCode).toBe(200);
  });

  it('needs a user, unlike reading one', async () => {
    const { token } = (await share()).json();
    const attempt = await app.inject({ method: 'DELETE', url: `/api/shared/trip/${token}` });
    expect(attempt.statusCode).toBe(401);
  });

  it('cannot be done twice', async () => {
    const { token } = (await share()).json();
    await app.inject({ method: 'DELETE', url: `/api/shared/trip/${token}`, headers: dave });
    const again = await app.inject({
      method: 'DELETE',
      url: `/api/shared/trip/${token}`,
      headers: dave,
    });
    expect(again.statusCode).toBe(404);
  });
});

describe('the list of what has been shared', () => {
  it('shows this account s cards and what each one says', async () => {
    const { token } = (await share({ show: { dates: true } })).json();
    const { shares } = (
      await app.inject({ method: 'GET', url: '/api/trip/shares', headers: dave })
    ).json();

    expect(shares).toHaveLength(1);
    expect(shares[0].token).toBe(token);
    expect(shares[0].shows).toEqual({
      title: false,
      dates: true,
      merchants: false,
      categories: false,
    });
  });

  it('keeps a revoked card on the list, with the date it was withdrawn', async () => {
    const { token } = (await share()).json();
    await app.inject({ method: 'DELETE', url: `/api/shared/trip/${token}`, headers: dave });

    const { shares } = (
      await app.inject({ method: 'GET', url: '/api/trip/shares', headers: dave })
    ).json();
    expect(shares[0].revokedAt).not.toBeNull();
  });

  it('shows nobody else s', async () => {
    await share();
    const { shares } = (
      await app.inject({ method: 'GET', url: '/api/trip/shares', headers: sam })
    ).json();
    expect(shares).toEqual([]);
  });
});

describe('deleting the account', () => {
  it('stops every card the person published', async () => {
    const { token } = (await share()).json();
    expect((await read(token)).statusCode).toBe(200);

    const deleted = await app.inject({
      method: 'DELETE',
      url: '/api/account',
      headers: dave,
      payload: { confirm: 'delete my account' },
    });
    expect(deleted.statusCode).toBe(200);

    expect((await read(token)).statusCode).toBe(404);
    expect(store.tripSharesOf('dave')).toEqual([]);
  });
});
