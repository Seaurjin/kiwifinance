/**
 * The experiments, as the server actually applies them.
 *
 * The package's own tests prove the split is stable and even. These prove the
 * two things that can only go wrong here: that the flag being unset leaves
 * the product exactly as it shipped, and that turning a flag on or off cannot
 * reach backwards into a trial somebody is already running.
 */

import { createLocalVerifier } from '@kiwi/auth';
import {
  EXPERIMENTS,
  NOTHING_RUNNING,
  PAYWALL,
  TRIAL_LENGTH,
  runningFromEnv,
  variantFor,
} from '@kiwi/experiments';
import { TRIAL_DAYS } from '@kiwi/pricing';
import { LedgerStore } from '@kiwi/store';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildServer, type ServerOptions } from '../src/server.ts';

const TODAY = '2026-12-21';
const ADMIN = 'admin-secret';

let app: FastifyInstance | null = null;

async function serve(extra: Partial<ServerOptions> = {}): Promise<FastifyInstance> {
  const store = LedgerStore.open(':memory:');
  const built = buildServer({
    store,
    today: () => TODAY,
    verifier: createLocalVerifier(),
    ...extra,
  });
  await built.ready();
  app = built;
  return built;
}

afterEach(async () => {
  delete process.env['KIWI_EXPERIMENTS'];
  delete process.env['KIWI_ADMIN_TOKEN'];
  if (app !== null) await app.close();
  app = null;
});

const headers = (who: string) => ({ authorization: `Bearer local:${who}:write` });

const account = (server: FastifyInstance, who: string) =>
  server.inject({ method: 'GET', url: '/api/account', headers: headers(who) });

const startTrial = (server: FastifyInstance, who: string) =>
  server.inject({ method: 'POST', url: '/api/account/trial', headers: headers(who) });

/** Somebody the named experiment puts in its second arm. */
function someoneIn(experimentId: string, variant: string): string {
  const experiment = EXPERIMENTS.find((candidate) => candidate.id === experimentId);
  if (experiment === undefined) throw new Error(`No experiment ${experimentId}`);
  const running = runningFromEnv({ KIWI_EXPERIMENTS: experimentId });
  for (let index = 0; index < 500; index += 1) {
    const who = `person-${index}`;
    if (variantFor(experiment, who, running) === variant) return who;
  }
  throw new Error(`Nobody landed in ${variant}`);
}

describe('with the flag unset', () => {
  it('leaves the product exactly as it shipped', async () => {
    const server = await serve();
    const body = (await account(server, 'dave')).json();

    expect(body.experiments).toEqual({ trial_length: 'fourteen', paywall: 'soft' });
    expect(body.paywall).toEqual({ showAt: 'limit', dismissible: true, remindAfterDays: 7 });
  });

  it('gives everybody the standard trial', async () => {
    const server = await serve();
    for (const who of ['dave', 'sam', 'ling', someoneIn('trial_length', 'seven')]) {
      const started = await startTrial(server, who);
      expect(started.json().trialDays).toBe(TRIAL_DAYS);
    }
  });

  it('is what KIWI_EXPERIMENTS being absent from the environment means', async () => {
    const server = await serve();
    expect((await account(server, 'dave')).json().experiments.trial_length).toBe('fourteen');
  });
});

describe('with an experiment running', () => {
  it('gives the short arm seven days and the control fourteen', async () => {
    const server = await serve({ experiments: runningFromEnv({ KIWI_EXPERIMENTS: 'trial_length' }) });

    const short = someoneIn('trial_length', 'seven');
    const long = someoneIn('trial_length', 'fourteen');

    expect((await startTrial(server, short)).json().trialDays).toBe(7);
    expect((await startTrial(server, long)).json().trialDays).toBe(14);
  });

  it('moves the ask on the firm arm and leaves it dismissible', async () => {
    const server = await serve({ experiments: runningFromEnv({ KIWI_EXPERIMENTS: 'paywall' }) });
    const firm = someoneIn('paywall', 'firm');

    const body = (await account(server, firm)).json();
    expect(body.paywall.showAt).toBe('first_capture');
    expect(body.paywall.dismissible).toBe(true);
    expect(body.paywall.remindAfterDays).toBe(2);
  });

  it('runs only the experiment named, and leaves the other on its control', async () => {
    const server = await serve({ experiments: runningFromEnv({ KIWI_EXPERIMENTS: 'paywall' }) });
    const short = someoneIn('trial_length', 'seven');

    expect((await account(server, short)).json().experiments.trial_length).toBe('fourteen');
    expect((await startTrial(server, short)).json().trialDays).toBe(TRIAL_DAYS);
  });

  it('reads the flag from the environment when nothing is injected', async () => {
    process.env['KIWI_EXPERIMENTS'] = 'trial_length';
    const server = await serve();
    const short = someoneIn('trial_length', 'seven');
    expect((await startTrial(server, short)).json().trialDays).toBe(7);
  });

  it('tells the same account the same arm on every call', async () => {
    const server = await serve({
      experiments: runningFromEnv({ KIWI_EXPERIMENTS: 'trial_length,paywall' }),
    });
    const first = (await account(server, 'dave')).json().experiments;
    for (let index = 0; index < 5; index += 1) {
      expect((await account(server, 'dave')).json().experiments).toEqual(first);
    }
  });
});

describe('a variant never reaches backwards', () => {
  it('does not shorten a trial that is already running when the flag goes on', async () => {
    // Started with nothing running: fourteen days, stored as a date.
    const store = LedgerStore.open(':memory:');
    const before = buildServer({ store, today: () => TODAY, verifier: createLocalVerifier() });
    await before.ready();
    const short = someoneIn('trial_length', 'seven');
    const started = await startTrial(before, short);
    expect(started.json().trialDays).toBe(14);
    const endsAt = started.json().trialEndsAt;
    await before.close();

    // Now the experiment is switched on, over the same database.
    const after = buildServer({
      store,
      today: () => TODAY,
      verifier: createLocalVerifier(),
      experiments: runningFromEnv({ KIWI_EXPERIMENTS: 'trial_length' }),
    });
    await after.ready();
    app = after;

    const again = await startTrial(after, short);
    expect(again.json().started).toBe(false);
    expect(again.json().trialEndsAt).toBe(endsAt);
  });

  it('does not lengthen a short trial when the flag goes off', async () => {
    const store = LedgerStore.open(':memory:');
    const short = someoneIn('trial_length', 'seven');

    const before = buildServer({
      store,
      today: () => TODAY,
      verifier: createLocalVerifier(),
      experiments: runningFromEnv({ KIWI_EXPERIMENTS: 'trial_length' }),
    });
    await before.ready();
    const endsAt = (await startTrial(before, short)).json().trialEndsAt;
    await before.close();

    const after = buildServer({
      store,
      today: () => TODAY,
      verifier: createLocalVerifier(),
      experiments: NOTHING_RUNNING,
    });
    await after.ready();
    app = after;

    expect((await startTrial(after, short)).json().trialEndsAt).toBe(endsAt);
  });
});

describe('the operator report', () => {
  const read = (server: FastifyInstance) =>
    server.inject({
      method: 'GET',
      url: '/api/admin/funnel',
      headers: { authorization: `Bearer ${ADMIN}` },
    });

  it('names every experiment and says which are off', async () => {
    process.env['KIWI_ADMIN_TOKEN'] = ADMIN;
    const server = await serve({ experiments: runningFromEnv({ KIWI_EXPERIMENTS: 'paywall' }) });
    await account(server, 'dave');

    const body = (await read(server)).json();
    expect(body.experiments.map((row: { experiment: string }) => row.experiment)).toEqual(
      EXPERIMENTS.map((experiment) => experiment.id),
    );

    const trial = body.experiments.find(
      (row: { experiment: string }) => row.experiment === TRIAL_LENGTH.id,
    );
    expect(trial.running).toBe(false);
    expect(trial.verdict).toMatch(/Not running/);

    const paywall = body.experiments.find(
      (row: { experiment: string }) => row.experiment === PAYWALL.id,
    );
    expect(paywall.running).toBe(true);
    expect(paywall.verdict).toMatch(/Too early/);
  });

  it('holds no identifier of any kind', async () => {
    process.env['KIWI_ADMIN_TOKEN'] = ADMIN;
    const server = await serve({ experiments: runningFromEnv({ KIWI_EXPERIMENTS: 'paywall' }) });
    await account(server, 'dave');
    await startTrial(server, 'dave');

    const text = (await read(server)).body;
    expect(text).not.toContain('dave');
    expect(text).not.toContain('user_id');
  });

  it('refuses to report a rate before the arms are full', async () => {
    process.env['KIWI_ADMIN_TOKEN'] = ADMIN;
    const server = await serve({
      experiments: runningFromEnv({ KIWI_EXPERIMENTS: 'trial_length,paywall' }),
    });
    await account(server, 'dave');
    await startTrial(server, 'dave');

    for (const row of (await read(server)).json().experiments) {
      expect(row.enoughData).toBe(false);
      expect(row.verdict).toMatch(/Too early/);
    }
  });
});
