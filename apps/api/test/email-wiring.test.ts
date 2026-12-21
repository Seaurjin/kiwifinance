/**
 * What the server does with mail, and what it refuses to let mail do to it.
 *
 * The behaviour under test is mostly negative: a provider outage must not
 * reach the person who submitted a form, a confirmation must not go twice,
 * and an unsubscribe route must not become a way to find out whose address is
 * on the list.
 */

import { createLocalVerifier } from '@kiwi/auth';
import { noopSender, recordingSender } from '@kiwi/email';
import { LedgerStore } from '@kiwi/store';
import type { TokenVerifier } from '@kiwi/auth';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.ts';

const TODAY = '2026-12-20';
const SITE = 'https://example.test';

let app: FastifyInstance;

afterEach(async () => {
  if (app !== undefined) await app.close();
});

/** A verifier whose user has an address, which a local token never does. */
function verifierWithEmail(email: string | null): TokenVerifier {
  return {
    mode: 'local',
    describe: 'a test user',
    async verify() {
      return { id: 'dave', email, scopes: ['read', 'write'] as const };
    },
  };
}

async function serverWith(
  mail: ReturnType<typeof recordingSender> | ReturnType<typeof noopSender>,
  verifier: TokenVerifier = createLocalVerifier(),
): Promise<FastifyInstance> {
  app = buildServer({
    store: LedgerStore.open(':memory:'),
    today: () => TODAY,
    verifier,
    email: mail,
    siteUrl: SITE,
  });
  await app.ready();
  return app;
}

const join = (server: FastifyInstance, email: string) =>
  server.inject({ method: 'POST', url: '/api/waitlist', payload: { email } });

describe('joining the waitlist', () => {
  it('sends one confirmation, to the address that joined', async () => {
    const mail = recordingSender();
    const server = await serverWith(mail);

    const response = await join(server, 'dave@example.com');

    expect(response.statusCode).toBe(201);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe('dave@example.com');
    expect(mail.sent[0]!.text).toContain(`${SITE}/?r=${response.json().code}`);
  });

  it('does not send a second copy when somebody submits twice', async () => {
    const mail = recordingSender();
    const server = await serverWith(mail);

    await join(server, 'dave@example.com');
    await join(server, 'DAVE@example.com');

    expect(mail.sent).toHaveLength(1);
  });

  it('still joins them when mail is not configured at all', async () => {
    // The repository's shipped state. A waitlist that only works once a
    // provider is paid for is a waitlist that does not work.
    const server = await serverWith(noopSender());
    const response = await join(server, 'dave@example.com');
    expect(response.statusCode).toBe(201);
    expect(response.json().code).toMatch(/^[A-Z0-9]+$/);
  });

  it('still joins them when the provider is down', async () => {
    const exploding = {
      describe: 'a provider having a bad day',
      configured: true,
      async send(): Promise<never> {
        throw new Error('ECONNREFUSED');
      },
    };
    app = buildServer({
      store: LedgerStore.open(':memory:'),
      today: () => TODAY,
      verifier: createLocalVerifier(),
      email: exploding,
      siteUrl: SITE,
    });
    await app.ready();

    const response = await join(app, 'dave@example.com');
    expect(response.statusCode).toBe(201);
  });

  it('sends nothing for an address it refused', async () => {
    const mail = recordingSender();
    const server = await serverWith(mail);
    const response = await join(server, 'not-an-address');
    expect(response.statusCode).toBe(400);
    expect(mail.sent).toHaveLength(0);
  });
});

describe('leaving the waitlist', () => {
  it('takes the row away', async () => {
    const mail = recordingSender();
    const server = await serverWith(mail);
    const code = (await join(server, 'dave@example.com')).json().code;

    const left = await server.inject({
      method: 'POST',
      url: `/api/waitlist/${code}/unsubscribe`,
    });

    expect(left.statusCode).toBe(200);
    const check = await server.inject({ method: 'GET', url: `/api/waitlist/${code}` });
    expect(check.statusCode).toBe(404);
  });

  it('needs no token, because the person has no account', async () => {
    const server = await serverWith(recordingSender());
    const code = (await join(server, 'dave@example.com')).json().code;
    const left = await server.inject({
      method: 'POST',
      url: `/api/waitlist/${code}/unsubscribe`,
    });
    expect(left.statusCode).toBe(200);
  });

  it('answers the same for a code that was never real', async () => {
    // Otherwise this route is an oracle: a code sits in the clear in an inbox,
    // and a 404 would tell anyone holding a list of them which are genuine.
    const server = await serverWith(recordingSender());
    const left = await server.inject({ method: 'POST', url: '/api/waitlist/NOPE99/unsubscribe' });
    expect(left.statusCode).toBe(200);
    expect(left.json()).toEqual({ ok: true });
  });

  it('is not a GET, so a mail client cannot do it by prefetching', async () => {
    const server = await serverWith(recordingSender());
    const code = (await join(server, 'dave@example.com')).json().code;
    const prefetched = await server.inject({
      method: 'GET',
      url: `/api/waitlist/${code}/unsubscribe`,
    });
    expect(prefetched.statusCode).toBe(404);

    const check = await server.inject({ method: 'GET', url: `/api/waitlist/${code}` });
    expect(check.statusCode).toBe(200);
  });
});

describe('deleting an account', () => {
  const confirm = { confirm: 'delete my account' };

  it('says so, to the address the identity provider gave', async () => {
    const mail = recordingSender();
    const server = await serverWith(mail, verifierWithEmail('dave@example.com'));

    const response = await server.inject({
      method: 'DELETE',
      url: '/api/account',
      headers: { authorization: 'Bearer anything' },
      payload: confirm,
    });

    expect(response.statusCode).toBe(200);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe('dave@example.com');
    expect(mail.sent[0]!.subject).toMatch(/deleted/i);
    // There is nothing left to unsubscribe from.
    expect(mail.sent[0]!.text).not.toContain('unsubscribe');
  });

  it('deletes anyway when there is no address to tell', async () => {
    // Apple's private relay and local development tokens both carry none.
    const mail = recordingSender();
    const server = await serverWith(mail, verifierWithEmail(null));

    const response = await server.inject({
      method: 'DELETE',
      url: '/api/account',
      headers: { authorization: 'Bearer anything' },
      payload: confirm,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().ok).toBe(true);
    expect(mail.sent).toHaveLength(0);
  });

  it('sends nothing when the confirmation is missing', async () => {
    const mail = recordingSender();
    const server = await serverWith(mail, verifierWithEmail('dave@example.com'));

    const response = await server.inject({
      method: 'DELETE',
      url: '/api/account',
      headers: { authorization: 'Bearer anything' },
      payload: {},
    });

    expect(response.statusCode).toBe(400);
    expect(mail.sent).toHaveLength(0);
  });
});
