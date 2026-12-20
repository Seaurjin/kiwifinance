/**
 * The backup route's door.
 *
 * It is the one route that reads the whole database and hands it somewhere
 * else, and it is reachable by anyone who knows the URL, so the tests here are
 * about who gets in rather than about what the backup contains (that is
 * packages/backup/test). The case that matters most is the first: with no
 * secret configured the route must be shut, not open.
 */

import { createLocalVerifier } from '@kiwi/auth';
import { LedgerStore, seedDemo } from '@kiwi/store';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.ts';

const TODAY = '2026-12-20';
const SECRET = 'a-backup-token-nobody-can-guess';

let app: FastifyInstance;
let previous: string | undefined;

beforeEach(async () => {
  previous = process.env['KIWI_BACKUP_TOKEN'];
  const store = LedgerStore.open(':memory:');
  seedDemo(store, TODAY, { ownerId: 'dave' });
  app = buildServer({ store, today: () => TODAY, verifier: createLocalVerifier() });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  if (previous === undefined) delete process.env['KIWI_BACKUP_TOKEN'];
  else process.env['KIWI_BACKUP_TOKEN'] = previous;
});

const post = (authorization?: string) =>
  app.inject({
    method: 'POST',
    url: '/api/admin/backup',
    ...(authorization === undefined ? {} : { headers: { authorization } }),
  });

describe('POST /api/admin/backup', () => {
  it('is shut, not open, when no secret is configured', async () => {
    delete process.env['KIWI_BACKUP_TOKEN'];

    const response = await post();

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: 'backup_not_configured' });
  });

  it('refuses a caller with no token', async () => {
    process.env['KIWI_BACKUP_TOKEN'] = SECRET;
    expect((await post()).statusCode).toBe(401);
  });

  it('refuses the wrong token', async () => {
    process.env['KIWI_BACKUP_TOKEN'] = SECRET;
    expect((await post('Bearer not-the-token')).statusCode).toBe(401);
  });

  it('refuses a token that is only the right prefix', async () => {
    process.env['KIWI_BACKUP_TOKEN'] = SECRET;
    expect((await post(`Bearer ${SECRET.slice(0, -1)}`)).statusCode).toBe(401);
  });

  it('does not accept a user token, however valid', async () => {
    process.env['KIWI_BACKUP_TOKEN'] = SECRET;
    // An operator route is not something a signed-in person may reach.
    expect((await post('Bearer local:dave')).statusCode).toBe(401);
  });

  it('lets the right token in, and says there is nowhere to put it', async () => {
    process.env['KIWI_BACKUP_TOKEN'] = SECRET;

    const response = await post(`Bearer ${SECRET}`);

    // No R2 configured in the tests, which is the repository's default: the
    // route is reached, and reports the real obstacle rather than a 401.
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ ok: false, key: null });
    expect((response.json() as { describe: string }).describe).toContain('no object storage');
  });
});
