/**
 * The backup, end to end, against a storage double.
 *
 * The test that matters here is the last one: it does not check that an
 * upload happened, it takes what was uploaded, gunzips it, opens it as a
 * database and reads the rows back out. A backup is only a backup if it
 * restores, and every other assertion in this file would pass just as
 * happily for a corrupt file of the right size.
 */

import { gunzipSync } from 'node:zlib';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LedgerStore, seedDemo } from '@kiwi/store';
import { backupKey, createNullStorage, type ReceiptStorage, type StoredObject } from '@kiwi/storage';
import { describe, expect, it } from 'vitest';
import { runBackup } from '../src/index.ts';

const TODAY = '2026-12-20';

/** Keeps what it was given, so a test can open it. */
function recordingStorage(): ReceiptStorage & { written: Map<string, Uint8Array> } {
  const written = new Map<string, Uint8Array>();
  return {
    written,
    enabled: true,
    describe: 'receipts: a test double',
    async put({ key, body, contentType }): Promise<StoredObject> {
      written.set(key, body);
      return { key, bytes: body.byteLength, contentType };
    },
    async linkTo() {
      return null;
    },
    async remove(key) {
      written.delete(key);
    },
    async applyRetention() {
      /* nothing to apply */
    },
  };
}

const seeded = (): { store: LedgerStore; ledgerId: string } => {
  const store = LedgerStore.open(join(mkdtempSync(join(tmpdir(), 'kiwi-live-')), 'kiwi.db'));
  return { store, ledgerId: seedDemo(store, TODAY, { ownerId: 'dave' }).ledgerId };
};

describe('runBackup', () => {
  it('uploads one object, named for the day', async () => {
    const { store } = seeded();
    const storage = recordingStorage();

    const result = await runBackup({ store, storage, today: TODAY });

    expect(result.ok).toBe(true);
    expect(result.key).toBe('backups/2026/2026-12-20.db.gz');
    expect([...storage.written.keys()]).toEqual([backupKey(TODAY)]);
  });

  it('gzips, so the upload is smaller than the database', async () => {
    const { store } = seeded();
    const storage = recordingStorage();

    const result = await runBackup({ store, storage, today: TODAY });

    expect(result.rawBytes).toBeGreaterThan(0);
    expect(result.bytes).toBeLessThan(result.rawBytes);
  });

  it('overwrites the same day rather than piling up', async () => {
    const { store } = seeded();
    const storage = recordingStorage();

    await runBackup({ store, storage, today: TODAY });
    await runBackup({ store, storage, today: TODAY });

    expect(storage.written.size).toBe(1);
  });

  it('leaves no plaintext copy behind, even when the upload fails', async () => {
    const { store } = seeded();
    const scratchDir = mkdtempSync(join(tmpdir(), 'kiwi-scratch-'));
    const failing: ReceiptStorage = {
      ...recordingStorage(),
      async put() {
        throw new Error('R2 said no');
      },
    };

    await expect(runBackup({ store, storage: failing, today: TODAY, scratchDir })).rejects.toThrow(
      'R2 said no',
    );
    // The directory itself goes too: the snapshot is every ledger in the clear.
    expect(() => readdirSync(scratchDir)).toThrow();
  });

  it('says so rather than failing when there is nowhere to put it', async () => {
    const { store } = seeded();

    const result = await runBackup({ store, storage: createNullStorage(), today: TODAY });

    expect(result.ok).toBe(false);
    expect(result.key).toBeNull();
    expect(result.describe).toContain('no object storage configured');
  });

  it('restores: the uploaded bytes open as a database with the same rows in them', async () => {
    const { store, ledgerId } = seeded();
    const storage = recordingStorage();
    const before = store.listTransactions(ledgerId, { limit: 500 });
    expect(before.length).toBeGreaterThan(0);

    await runBackup({ store, storage, today: TODAY });

    // What a restore actually is: fetch the object, gunzip it, open it.
    const uploaded = storage.written.get(backupKey(TODAY))!;
    const restoredPath = join(mkdtempSync(join(tmpdir(), 'kiwi-restore-')), 'kiwi.db');
    writeFileSync(restoredPath, gunzipSync(uploaded));

    const restored = LedgerStore.open(restoredPath);
    expect(restored.listLedgers('dave').map((ledger) => ledger.id)).toEqual([ledgerId]);
    expect(restored.listTransactions(ledgerId, { limit: 500 })).toEqual(before);
  });
});
