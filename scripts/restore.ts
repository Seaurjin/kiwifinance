/**
 * `pnpm backup:restore <YYYY-MM-DD|key> [outputPath]`
 *
 * Fetches one nightly backup out of R2, gunzips it, and checks that what came
 * out is a database with rows in it. It does not touch the live ledger: the
 * last step — putting the file on the volume — is deliberately a human's, and
 * the script prints the exact commands for it.
 *
 * This exists because a restore that has only ever been described is not a
 * restore. The path it follows is the same one the test in
 * packages/backup/test walks, against the real bucket instead of a double.
 */

import { gunzipSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { backupKey, storageFromEnv } from '@kiwi/storage';
import { LedgerStore } from '@kiwi/store';

const [argument, output = 'restored.db'] = process.argv.slice(2);

if (argument === undefined) {
  console.error('Usage: pnpm backup:restore <YYYY-MM-DD|object-key> [outputPath]');
  process.exit(2);
}

const storage = storageFromEnv();
if (!storage.enabled) {
  console.error(`Nothing to restore from — ${storage.describe}.`);
  console.error('Set R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY first.');
  process.exit(1);
}

const key = /^\d{4}-\d{2}-\d{2}$/.test(argument) ? backupKey(argument) : argument;
console.log(`Fetching ${key}…`);

const link = await storage.linkTo(key, 300);
if (link === null) {
  console.error(`No link for ${key}. Either it has expired out of the bucket, or the key is wrong.`);
  process.exit(1);
}

const response = await fetch(link);
if (!response.ok) {
  console.error(`R2 answered ${response.status} for ${key}.`);
  process.exit(1);
}

const gzipped = new Uint8Array(await response.arrayBuffer());
const plain = gunzipSync(gzipped);
writeFileSync(output, plain);
console.log(`${gzipped.byteLength} bytes gzipped → ${plain.byteLength} bytes at ${output}`);

// The check that matters: open it and count. A truncated or corrupt download
// is the failure this is for, and it is invisible until something reads it.
const restored = LedgerStore.open(output);
const ledgers = restored.listLedgers();
const transactions = ledgers.reduce(
  (total, ledger) => total + restored.listTransactions(ledger.id, { limit: 100_000 }).length,
  0,
);
restored.close();

console.log(`Opened it: ${ledgers.length} ledger(s), ${transactions} transaction(s).`);

if (ledgers.length === 0) {
  console.error('::warning:: No ledgers in it. That is either a very early backup or a bad one.');
}

console.log(`
To put it live, with the service stopped so nothing writes underneath you:

  1. Railway → the service → Settings → stop it (or scale replicas to 0).
  2. Upload ${output} to the volume as /data/kiwi.db — Railway's volume browser,
     or 'railway run' with the volume mounted.
  3. Start the service and check /health, then that a ledger you recognise is there.

Keep the file that was on the volume until you are sure. A restore onto a
volume whose data was only partly lost can lose the rest.`);
