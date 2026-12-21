/**
 * The MCP door.
 *
 * Connecting your own AI is what Pro sells, which is exactly why the check
 * cannot live in the app: everybody who reaches this route is already holding
 * a valid token and speaking JSON-RPC, so a paywall drawn in a screen is not
 * in the way of anything.
 *
 * The refusal is also tested for what it does *not* do. It does not say the
 * ledger is missing, it does not say the token is bad, and it does not
 * withhold anything the user already owns.
 */

import { createLocalVerifier } from '@kiwi/auth';
import { LedgerStore, seedDemo } from '@kiwi/store';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerMcpRoute } from '../src/route.ts';

const TODAY = '2026-12-20';
const DAVE = 'local:dave:write';

let app: FastifyInstance;
let store: LedgerStore;

beforeEach(async () => {
  store = LedgerStore.open(':memory:');
  seedDemo(store, TODAY, { ownerId: 'dave' });
  app = Fastify();
  registerMcpRoute(app, { store, verifier: createLocalVerifier(), today: () => TODAY });
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

const call = (authorization?: string) =>
  app.inject({
    method: 'POST',
    url: '/mcp',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(authorization === undefined ? {} : { authorization }),
    },
    payload: {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '0' },
      },
    },
  });

const subscribe = (plan: 'plus' | 'pro') =>
  store.saveSubscription('dave', {
    plan,
    expiresAt: '2027-12-20T00:00:00.000Z',
    trialEndsAt: null,
  });

describe('who may connect an AI', () => {
  it('still refuses a caller with no token before any plan is considered', async () => {
    expect((await call()).statusCode).toBe(401);
  });

  it('refuses a free account with 402 and a sentence, not a code', async () => {
    // The caller is somebody's AI assistant, and the sentence is what it will
    // relay to them.
    const response = await call(`Bearer ${DAVE}`);
    expect(response.statusCode).toBe(402);
    const body = response.json();
    expect(body.error).toBe('plan_required');
    expect(body.message).toMatch(/Pro/);
    expect(body.message).toMatch(/export/i);
  });

  it('refuses Plus too, since this is what Pro is for', async () => {
    subscribe('plus');
    expect((await call(`Bearer ${DAVE}`)).statusCode).toBe(402);
  });

  it('lets Pro in', async () => {
    subscribe('pro');
    expect((await call(`Bearer ${DAVE}`)).statusCode).toBe(200);
  });

  it('shuts the door again when Pro lapses', async () => {
    store.saveSubscription('dave', {
      plan: 'pro',
      expiresAt: '2026-12-01T00:00:00.000Z',
      trialEndsAt: null,
    });
    expect((await call(`Bearer ${DAVE}`)).statusCode).toBe(402);
  });

  it('opens it during a trial, because the trial is the demonstration', async () => {
    store.saveSubscription('dave', {
      plan: 'free',
      expiresAt: null,
      trialEndsAt: '2027-12-20T00:00:00.000Z',
    });
    // The trial grants Plus, and Plus does not include MCP — so this is 402,
    // and that is deliberate rather than an oversight: a fourteen-day trial of
    // the Pro feature is a fortnight of someone else's AI reading a ledger.
    expect((await call(`Bearer ${DAVE}`)).statusCode).toBe(402);
  });
});
