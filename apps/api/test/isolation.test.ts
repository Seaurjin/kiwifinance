/**
 * FR-ACC-02, as a test rather than a promise.
 *
 * Two users, two ledgers, one server. Everything here asks the same
 * question from a different angle: can B reach A's data by any route the API
 * exposes — by ledger id, by transaction id, by a report, by the drill-down
 * list, by the CSV link?
 *
 * The expected answer is **404 and not 403**. Telling B that A's ledger
 * exists but is not theirs is already more than asking should reveal; an id
 * that is not yours and an id that never existed look identical from outside.
 */

import { createLocalVerifier } from '@kiwi/auth';
import { LedgerStore, seedDemo } from '@kiwi/store';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.ts';

const TODAY = '2026-03-21';

let app: FastifyInstance;
let store: LedgerStore;

let aLedger: string;
let aAccount: string;
let aTransaction: string;
let bLedger: string;

const A = 'Bearer local:user-a';
const B = 'Bearer local:user-b';

beforeEach(async () => {
  store = LedgerStore.open(':memory:').withClock(() => '2026-03-21T00:00:00.000Z');

  const a = seedDemo(store, TODAY, { ownerId: 'user-a' });
  aLedger = a.ledgerId;
  aAccount = a.accountIds.sgd;
  aTransaction = store.listTransactions(aLedger, { limit: 1 })[0]!.id;

  bLedger = store.createLedger({ name: 'B', baseCurrency: 'USD', ownerId: 'user-b' }).id;

  app = buildServer({ store, today: () => TODAY, verifier: createLocalVerifier() });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  store.close();
});

const as = (token: string, options: { method?: string; url: string; payload?: unknown }) =>
  app.inject({
    method: (options.method ?? 'GET') as 'GET',
    url: options.url,
    headers: { authorization: token },
    ...(options.payload === undefined ? {} : { payload: options.payload as object }),
  });

const json = <T = Record<string, any>>(response: { payload: string }): T =>
  JSON.parse(response.payload) as T;

describe('a request without a usable token', () => {
  it('is refused, and says which part was wrong', async () => {
    const missing = await app.inject({ url: '/api/ledgers' });
    expect(missing.statusCode).toBe(401);
    expect(json(missing).error).toBe('auth_missing');

    const malformed = await app.inject({
      url: '/api/ledgers',
      headers: { authorization: 'local:user-a' },
    });
    expect(malformed.statusCode).toBe(401);
    expect(json(malformed).error).toBe('auth_malformed');

    const invalid = await app.inject({
      url: '/api/ledgers',
      headers: { authorization: 'Bearer nonsense' },
    });
    expect(invalid.statusCode).toBe(401);
    expect(json(invalid).error).toBe('auth_invalid');
  });

  it('still reaches health, which has no ledger behind it', async () => {
    expect((await app.inject({ url: '/health' })).statusCode).toBe(200);
  });
});

describe('a user sees their own ledgers and no others', () => {
  it('lists only their own', async () => {
    const a = json(await as(A, { url: '/api/ledgers' })).ledgers;
    const b = json(await as(B, { url: '/api/ledgers' })).ledgers;

    expect(a.map((ledger: { id: string }) => ledger.id)).toEqual([aLedger]);
    expect(b.map((ledger: { id: string }) => ledger.id)).toEqual([bLedger]);
  });

  it('can read its own ledger, as a control on every refusal below', async () => {
    const response = await as(A, { url: `/api/ledgers/${aLedger}` });
    expect(response.statusCode).toBe(200);
    expect(json(response).ledger.id).toBe(aLedger);
  });
});

describe("B cannot reach A's ledger by any route", () => {
  // Both `url` and `payload` are functions: the ids they need are set in
  // beforeEach, and this array is built when the file is collected.
  const routes: { what: string; method?: string; url: () => string; payload?: () => unknown }[] = [
    { what: 'the ledger itself', url: () => `/api/ledgers/${aLedger}` },
    { what: 'its accounts and totals', url: () => `/api/ledgers/${aLedger}/categories` },
    { what: 'its transactions', url: () => `/api/ledgers/${aLedger}/transactions` },
    { what: 'its saved reports', url: () => `/api/ledgers/${aLedger}/saved-reports` },
    { what: 'its MCP access log', url: () => `/api/ledgers/${aLedger}/mcp-access` },
    { what: 'a standard report', url: () => `/api/ledgers/${aLedger}/reports/monthly_review` },
    { what: 'the CSV export', url: () => `/api/ledgers/${aLedger}/export.csv` },
    {
      what: 'a written transaction',
      method: 'POST',
      url: () => `/api/ledgers/${aLedger}/transactions`,
      payload: () => ({
        accountId: aAccount,
        kind: 'expense',
        date: TODAY,
        amountMinor: -100,
        currency: 'SGD',
      }),
    },
    {
      what: 'an ad-hoc report',
      method: 'POST',
      url: () => `/api/ledgers/${aLedger}/reports/run`,
      payload: () => ({
        version: 1,
        title: 'Peeking',
        period: { from: '2026-03-01', to: '2026-03-31' },
        blocks: [{ type: 'metric_row', metrics: ['expense_total'] }],
      }),
    },
    {
      what: 'a planned report',
      method: 'POST',
      url: () => `/api/ledgers/${aLedger}/reports/plan`,
      payload: () => ({ question: 'what did they spend' }),
    },
    {
      what: 'an extraction',
      method: 'POST',
      url: () => `/api/ledgers/${aLedger}/capture/extract`,
      payload: () => ({ text: 'lunch 35' }),
    },
  ];

  it.each(routes)('$what', async ({ method, url, payload }) => {
    const response = await as(B, { url: url(), ...(method ? { method } : {}), payload: payload?.() });
    expect(response.statusCode).toBe(404);
  });

  it('and A can do the same things', async () => {
    for (const route of routes) {
      const response = await as(A, {
        url: route.url(),
        ...(route.method ? { method: route.method } : {}),
        payload: route.payload?.(),
      });
      expect(
        [200, 201],
        `${route.what} for its own owner: ${response.payload.slice(0, 200)}`,
      ).toContain(response.statusCode);
    }
  });
});

describe("B cannot reach A's rows by their own ids", () => {
  it('cannot read one', async () => {
    expect((await as(B, { url: `/api/transactions/${aTransaction}/trace` })).statusCode).toBe(404);
  });

  it('cannot edit one', async () => {
    const response = await as(B, {
      method: 'PATCH',
      url: `/api/transactions/${aTransaction}`,
      payload: { note: 'changed by someone else' },
    });
    expect(response.statusCode).toBe(404);
    expect(store.getTransaction(aTransaction)?.note).not.toBe('changed by someone else');
  });

  it('cannot delete one', async () => {
    const response = await as(B, { method: 'DELETE', url: `/api/transactions/${aTransaction}` });
    expect(response.statusCode).toBe(404);
    expect(store.getTransaction(aTransaction)?.deletedAt).toBeNull();
  });

  it('cannot restore one it never owned', async () => {
    store.softDeleteTransaction(aTransaction);
    const response = await as(B, {
      method: 'POST',
      url: `/api/transactions/${aTransaction}/restore`,
    });
    expect(response.statusCode).toBe(404);
    expect(store.getTransaction(aTransaction)?.deletedAt).not.toBeNull();
  });

  it('gets nothing back when it asks for them in a drill-down', async () => {
    // A list of ids is the one place where refusing would be worse than
    // filtering: an error tells B which of its guesses were real.
    const response = await as(B, {
      method: 'POST',
      url: '/api/transactions/lookup',
      payload: { ids: [aTransaction] },
    });
    expect(response.statusCode).toBe(200);
    expect(json(response).transactions).toEqual([]);
  });

  it("cannot export someone else's saved report as a Skill", async () => {
    const saved = json(
      await as(A, {
        method: 'POST',
        url: `/api/ledgers/${aLedger}/saved-reports`,
        payload: {
          name: 'A private report',
          spec: {
            version: 1,
            title: 'A private report',
            period: { from: '2026-03-01', to: '2026-03-31' },
            blocks: [{ type: 'metric_row', metrics: ['expense_total'] }],
          },
        },
      }),
    ).report;

    const response = await as(B, {
      url: `/api/ledgers/${bLedger}/reports/${saved.id}/skill`,
    });
    expect(response.statusCode).toBe(404);
  });
});

describe('the CSV link', () => {
  it('accepts the token in the query, because a browser cannot send a header', async () => {
    const response = await app.inject({
      url: `/api/ledgers/${aLedger}/export.csv?token=local:user-a`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.payload).toContain('date,');
  });

  it("but not somebody else's", async () => {
    const response = await app.inject({
      url: `/api/ledgers/${aLedger}/export.csv?token=local:user-b`,
    });
    expect(response.statusCode).toBe(404);
  });
});
