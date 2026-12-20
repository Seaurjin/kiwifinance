/**
 * The nightly backup.
 *
 * The plan lists backups among the things that are never cut, and the reason
 * is structural rather than cautious: the ledger lives in one SQLite file on
 * one Railway volume. There is no replica. Lose the volume and the data is
 * simply gone — no support ticket recovers it.
 *
 * Three decisions worth stating, because each has a wrong version that looks
 * identical until the day it matters:
 *
 *   **A snapshot, not a file copy.** Copying a live SQLite file gives a backup
 *   that is sometimes fine and sometimes torn, depending on what was mid-write
 *   when it was read, and a torn one cannot be told from a good one without
 *   opening it. `LedgerStore.snapshotTo` uses VACUUM INTO, which is consistent
 *   by construction.
 *
 *   **The plaintext copy is deleted in a `finally`.** The snapshot is every
 *   user's ledger with no encryption around it. If the upload throws, that
 *   file must still go.
 *
 *   **Triggered from outside.** Railway's Serverless mode decides the service
 *   is idle from its *outbound* traffic, so a timer inside this process would
 *   keep it awake for ever and turn a $5 plan into a metered one. The schedule
 *   lives in GitHub Actions, which calls a route; see
 *   .github/workflows/backup.yml.
 */

import { backupKey, type ReceiptStorage } from '@kiwi/storage';
import type { LedgerStore } from '@kiwi/store';
import { gzipSync } from 'node:zlib';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface BackupResult {
  readonly ok: boolean;
  /** The object key, or null when nothing was written. */
  readonly key: string | null;
  /** Bytes uploaded, after gzip. */
  readonly bytes: number;
  /** Bytes of the snapshot before gzip, so the ratio is visible in a log. */
  readonly rawBytes: number;
  /** One line for a log or an HTTP response. */
  readonly describe: string;
}

export interface BackupOptions {
  readonly store: LedgerStore;
  readonly storage: ReceiptStorage;
  /** The date the backup is named after. Injected, so a test is reproducible. */
  readonly today: string;
  /** Overridden in tests; otherwise a fresh directory under the system temp. */
  readonly scratchDir?: string;
}

/**
 * Take one backup.
 *
 * Returns rather than throws when storage is not configured: that is the
 * repository's default state, and a scheduled job that fails loudly every
 * night for a bucket nobody has created yet trains everyone to ignore it.
 */
export async function runBackup(options: BackupOptions): Promise<BackupResult> {
  const { store, storage, today } = options;

  if (!storage.enabled) {
    return {
      ok: false,
      key: null,
      bytes: 0,
      rawBytes: 0,
      describe: `backup skipped: no object storage configured (${storage.describe})`,
    };
  }

  const directory = options.scratchDir ?? mkdtempSync(join(tmpdir(), 'kiwi-backup-'));
  const snapshot = join(directory, 'kiwi.db');

  try {
    store.snapshotTo(snapshot);
    const rawBytes = statSync(snapshot).size;
    const body = gzipSync(readFileSync(snapshot), { level: 9 });

    const key = backupKey(today);
    const stored = await storage.put({ key, body, contentType: 'application/gzip' });

    return {
      ok: true,
      key: stored.key,
      bytes: stored.bytes,
      rawBytes,
      describe: `backup ${stored.key}: ${rawBytes} bytes to ${stored.bytes} gzipped`,
    };
  } finally {
    // An unencrypted copy of every ledger. It goes whether the upload worked
    // or not — a failed backup must not leave one behind on the volume.
    rmSync(directory, { recursive: true, force: true });
  }
}
