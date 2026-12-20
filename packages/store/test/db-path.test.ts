/**
 * The startup check on KIWI_DB's directory.
 *
 * A first deploy fails at exactly one place if the volume is not writable by
 * the process, and SQLite's own message for it ("unable to open database
 * file") does not say that. These tests hold the legible message in place.
 */

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LedgerStore } from '../src/index.ts';

describe('the ledger database path', () => {
  it('creates the directory it is pointed at', () => {
    const root = mkdtempSync(join(tmpdir(), 'kiwi-db-'));
    const store = LedgerStore.open(join(root, 'nested', 'deeper', 'kiwi.db'));
    const ledger = store.createLedger({ name: 'L', baseCurrency: 'SGD' });
    expect(store.getLedger(ledger.id)?.name).toBe('L');
  });

  it('says which path and which variable when the directory cannot be made', () => {
    const root = mkdtempSync(join(tmpdir(), 'kiwi-db-'));
    // A file where a directory has to be: the same failure shape as a mount
    // this process cannot write to, and the one reproducible as root.
    const inTheWay = join(root, 'not-a-directory');
    writeFileSync(inTheWay, '');
    const path = join(inTheWay, 'kiwi.db');

    let message = '';
    try {
      LedgerStore.open(path);
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain(path);
    expect(message).toContain('KIWI_DB');
    expect(message).toContain('RAILWAY_RUN_UID=0');
  });

  it('leaves an in-memory store alone', () => {
    expect(() => LedgerStore.open(':memory:')).not.toThrow();
  });
});
