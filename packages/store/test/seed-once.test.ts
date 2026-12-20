/**
 * The demo seed runs at most once, and never into production.
 *
 * Found by running the real image against a mounted volume: the ledger id in
 * the startup line changed on every restart and the database file grew, because
 * the entry point seeded unconditionally. On Railway with Serverless sleeping
 * the service after ten idle minutes, a restart is an ordinary event, so this
 * would have filled the volume with identical "Personal" ledgers.
 */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LedgerStore, seedDemoOnce } from '../src/index.ts';

const TODAY = '2026-12-20';
const dbPath = (): string => join(mkdtempSync(join(tmpdir(), 'kiwi-seed-')), 'kiwi.db');

describe('seedDemoOnce', () => {
  it('seeds an empty store', () => {
    const store = LedgerStore.open(':memory:');
    const decision = seedDemoOnce(store, TODAY, { ownerId: 'demo', env: {} });
    expect(decision.ledgerId).not.toBeNull();
    expect(store.listLedgers('demo')).toHaveLength(1);
  });

  it('does not seed again when the store survives a restart', () => {
    const path = dbPath();

    const first = seedDemoOnce(LedgerStore.open(path), TODAY, { ownerId: 'demo', env: {} });
    const second = seedDemoOnce(LedgerStore.open(path), TODAY, { ownerId: 'demo', env: {} });

    expect(second.ledgerId).toBe(first.ledgerId);
    expect(second.describe).toContain('already present');
    expect(LedgerStore.open(path).listLedgers('demo')).toHaveLength(1);
  });

  it('never seeds in production', () => {
    const store = LedgerStore.open(':memory:');
    const decision = seedDemoOnce(store, TODAY, {
      ownerId: 'demo',
      env: { NODE_ENV: 'production' },
    });

    expect(decision.ledgerId).toBeNull();
    expect(decision.describe).toContain('production');
    expect(store.listLedgers('demo')).toHaveLength(0);
  });

  it('seeds in production when asked explicitly', () => {
    const store = LedgerStore.open(':memory:');
    const decision = seedDemoOnce(store, TODAY, {
      ownerId: 'demo',
      env: { NODE_ENV: 'production', KIWI_SEED_DEMO: '1' },
    });

    expect(decision.ledgerId).not.toBeNull();
    expect(store.listLedgers('demo')).toHaveLength(1);
  });
});
