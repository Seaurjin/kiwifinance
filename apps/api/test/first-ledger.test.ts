/**
 * A new account's first ledger.
 *
 * Until this existed, nothing in the API created a ledger — only the demo
 * seed did, and the seed belongs to the development user. So a real person
 * could sign in successfully and still be told there was no ledger, with no
 * request they could make to get one. The sign-in worked; the account was
 * simply empty for ever.
 */

import { createLocalVerifier } from '@kiwi/auth';
import { LedgerStore } from '@kiwi/store';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.ts';

const TODAY = '2026-03-21';

let app: FastifyInstance | null = null;

function serve(options: { defaultCurrency?: string } = {}): {
  app: FastifyInstance;
  store: LedgerStore;
} {
  const store = LedgerStore.open(':memory:');
  const built = buildServer({
    store,
    today: () => TODAY,
    verifier: createLocalVerifier(),
    ...options,
  });
  app = built;
  return { app: built, store };
}

const ledgers = async (server: FastifyInstance, who: string) => {
  const response = await server.inject({
    method: 'GET',
    url: '/api/ledgers',
    headers: { authorization: `Bearer local:${who}` },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { ledgers: { id: string; name: string; baseCurrency: string }[] })
    .ledgers;
};

afterEach(async () => {
  await app?.close();
  app = null;
});

describe('GET /api/ledgers for an account with nothing in it', () => {
  it('creates one, rather than answering with an empty list', async () => {
    const { app: server } = serve();
    const first = await ledgers(server, 'newcomer');

    expect(first).toHaveLength(1);
    expect(first[0]?.name).toBe('My ledger');
  });

  it('does not create another one on the next request', async () => {
    const { app: server, store } = serve();

    const first = await ledgers(server, 'newcomer');
    const second = await ledgers(server, 'newcomer');

    expect(second).toHaveLength(1);
    expect(second[0]?.id).toBe(first[0]?.id);
    expect(store.listLedgers('newcomer')).toHaveLength(1);
  });

  it('gives it the configured base currency', async () => {
    const { app: server } = serve({ defaultCurrency: 'GBP' });
    expect((await ledgers(server, 'newcomer'))[0]?.baseCurrency).toBe('GBP');
  });

  it('falls back to USD rather than writing a currency that is not one', async () => {
    // `createLedger` does not validate the code, so without this check a typo
    // in the environment would be written to the database and only surface
    // later, as a broken exponent a long way from its cause.
    const { app: server } = serve({ defaultCurrency: 'not a currency' });
    expect((await ledgers(server, 'newcomer'))[0]?.baseCurrency).toBe('USD');
  });

  it('gives each account its own, and shows nobody anyone else’s', async () => {
    const { app: server } = serve();

    const mine = await ledgers(server, 'user-a');
    const theirs = await ledgers(server, 'user-b');

    expect(theirs).toHaveLength(1);
    expect(theirs[0]?.id).not.toBe(mine[0]?.id);
    expect(await ledgers(server, 'user-a')).toHaveLength(1);
  });
});
