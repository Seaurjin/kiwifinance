/**
 * `pnpm r2:retention`
 *
 * Applies NFR-S-04 — uploaded receipts are deleted after thirty days — as a
 * rule on the bucket rather than a job somebody has to remember to run. R2
 * implements PutBucketLifecycleConfiguration, so the deletion is Cloudflare's
 * responsibility from then on, including for objects written by a version of
 * this code that no longer exists.
 *
 * Run it once after creating the bucket, and again if the retention period
 * ever changes. It is idempotent: the rule has a fixed id and replaces
 * itself.
 */

import { DEFAULT_RETENTION_DAYS, retentionRule, storageFromEnv } from '@kiwi/storage';

const storage = storageFromEnv();

if (!storage.enabled) {
  console.error(`Nothing to configure — ${storage.describe}.`);
  console.error('Set R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY first.');
  process.exit(1);
}

const days = Number(process.env['R2_RETENTION_DAYS'] ?? DEFAULT_RETENTION_DAYS);

console.log(`Applying to the bucket:\n${JSON.stringify(retentionRule(days), null, 2)}\n`);
await storage.applyRetention(days);
console.log(`Done. ${storage.describe}`);
