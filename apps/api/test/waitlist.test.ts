/**
 * The waitlist is the only thing a stranger can write to, so it is the only
 * part of the API worth attacking before launch. What follows is mostly about
 * what it refuses to tell them.
 */

import { createLocalVerifier } from '@kiwi/auth';
import { LedgerStore } from '@kiwi/store';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.ts';

const TODAY = '2026-12-19';

let app: FastifyInstance;
let store: LedgerStore;

beforeEach(async () => {
  store = LedgerStore.open(':memory:');
  app = buildServer({ store, today: () => TODAY, verifier: createLocalVerifier() });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  store.close();
});

const join = (payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: '/api/waitlist', payload });

const json = <T = Record<string, any>>(response: { payload: string }): T =>
  JSON.parse(response.payload) as T;

describe('joining', () => {
  it('needs no account, because that is the entire point', async () => {
    const response = await join({ email: 'dave@example.com', source: 'landing' });

    expect(response.statusCode).toBe(201);
    expect(json(response)).toMatchObject({ position: 1, referrals: 0, total: 1 });
    expect(json(response).code).toMatch(/^[A-Z2-9]{8}$/);
  });

  it('gives a code with none of the characters people mishear', async () => {
    // Read aloud, or typed from a screenshot. No 0/O, no 1/I/L.
    const code = json(await join({ email: 'dave@example.com' })).code;
    expect(code).not.toMatch(/[01OIL]/);
  });

  it('refuses something that is not an address', async () => {
    for (const email of ['', 'dave', 'dave@', '@example.com', 'a b@example.com']) {
      expect((await join({ email })).statusCode, email).toBe(400);
    }
  });

  it('is idempotent, and does not confirm whether an address is already listed', async () => {
    const first = json(await join({ email: 'dave@example.com' }));
    const second = await join({ email: 'DAVE@Example.com' });

    // An error here would be unfriendly, and would also answer "is this
    // address on the list?" for anyone who asked.
    expect(second.statusCode).toBe(201);
    expect(json(second).code).toBe(first.code);
    expect(json(second).total).toBe(1);
  });

  it('never sends an email address back', async () => {
    const response = await join({ email: 'dave@example.com' });
    expect(response.payload).not.toContain('dave@example.com');
  });
});

describe('referrals', () => {
  it('counts the people who came through a code', async () => {
    const dave = json(await join({ email: 'dave@example.com' })).code;
    await join({ email: 'ming@example.com', referredBy: dave });
    await join({ email: 'sara@example.com', referredBy: dave.toLowerCase() });

    const status = json(await app.inject({ url: `/api/waitlist/${dave}` }));
    expect(status).toMatchObject({ code: dave, position: 1, referrals: 2, total: 3 });
  });

  it('numbers people in the order they arrived, even within one millisecond', async () => {
    // An earlier version tied on the row's random id, so whoever joined
    // second was sometimes told they were first.
    const codes = [];
    for (const email of ['a@example.com', 'b@example.com', 'c@example.com']) {
      codes.push(json(await join({ email })).code);
    }

    const positions = [];
    for (const code of codes) {
      positions.push(json(await app.inject({ url: `/api/waitlist/${code}` })).position);
    }
    expect(positions).toEqual([1, 2, 3]);
  });

  it('accepts a code that no longer exists rather than turning someone away', async () => {
    const response = await join({ email: 'ming@example.com', referredBy: 'NOSUCHCO' });
    expect(response.statusCode).toBe(201);
  });

  it('answers an unknown code with nothing at all', async () => {
    expect((await app.inject({ url: '/api/waitlist/NOSUCHCO' })).statusCode).toBe(404);
  });

  it('reveals nothing about anyone else through a share link', async () => {
    await join({ email: 'dave@example.com' });
    const ming = json(await join({ email: 'ming@example.com' })).code;

    const status = await app.inject({ url: `/api/waitlist/${ming}` });
    expect(status.payload).not.toContain('@');
    expect(json(status).position).toBe(2);
  });
});

describe('the source label, which a stranger controls', () => {
  /** Read back through the code the join handed out — no new API to do it. */
  const sourceOf = async (email: string, source: unknown): Promise<string | null> => {
    const response = await join({ email, source });
    expect(response.statusCode).toBe(201);
    return store.getWaitlistByCode(json<{ code: string }>(response).code)?.source ?? null;
  };

  it('keeps a page slug, which is the whole point of it', async () => {
    expect(await sourceOf('a@example.com', 'multi-currency-expense-tracker')).toBe(
      'multi-currency-expense-tracker',
    );
  });

  it('drops anything that is not one, rather than turning anybody away', async () => {
    const hostile = [
      '<script>alert(1)</script>',
      'Landing Page',
      '../../etc/passwd',
      'a'.repeat(500),
      { nested: 'object' },
    ];

    for (const [index, value] of hostile.entries()) {
      // Dropped, not rejected: nobody loses their place over a label.
      expect(await sourceOf(`hostile-${index}@example.com`, value)).toBeNull();
    }
  });
});

describe('the rest of the API is unaffected', () => {
  it('still refuses everything else without a token', async () => {
    expect((await app.inject({ url: '/api/ledgers' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/waitlist' })).statusCode).toBe(400);
  });
});
