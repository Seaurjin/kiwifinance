/**
 * Where a receipt image lives.
 *
 * Cloudflare R2, over the S3 API. Two things made that the choice rather than
 * a bucket on the same platform as the server: it is already in use here, and
 * R2 charges nothing for egress — a receipt is written once and then looked at
 * occasionally for years, which is the shape that makes egress fees hurt.
 *
 * Three rules this file exists to hold:
 *
 *   **Nothing is stored unless it is configured.** With no keys, the store is
 *   a working no-op: `enabled` is false, the capture path still runs, and the
 *   API says plainly that there is no original to show. That keeps the demo
 *   and the tests offline, and it is also NFR-S-04's "recognise without
 *   uploading" as the default rather than an option.
 *
 *   **An image is never public.** Nothing is served from the bucket directly;
 *   a reader gets a presigned URL that expires in minutes, issued only after
 *   the API has checked that the transaction is theirs.
 *
 *   **Uploads expire.** NFR-S-04 asks for thirty days. R2 implements
 *   PutBucketLifecycleConfiguration, so that is a rule on the bucket rather
 *   than a cron job somebody has to remember to run.
 *
 * The AWS SDK is used here rather than hand-signed requests, against the habit
 * of the rest of this repository. Signature V4 is the one thing in this
 * codebase that cannot be verified without the live service: a wrong byte
 * produces a 403 and nothing else, and there is no R2 account to try it
 * against yet.
 */

import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutBucketLifecycleConfigurationCommand,
  PutObjectCommand,
  S3Client,
  type LifecycleRule,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/** NFR-S-04. Days an uploaded receipt survives if nobody deletes it first. */
export const DEFAULT_RETENTION_DAYS = 30;

/**
 * Days a nightly database backup is kept.
 *
 * Thirty dailies is the window in which someone notices that data went
 * missing. It is not the same number as a receipt's thirty days and does not
 * move with it: one is a privacy promise, the other is how far back a restore
 * can reach.
 */
export const DEFAULT_BACKUP_DAYS = 30;

/** How long a link to an original is good for. Long enough to open, not to share. */
export const DEFAULT_LINK_SECONDS = 300;

export interface StoredObject {
  /** The key, which is what goes in `provenance.ref`. */
  readonly key: string;
  readonly bytes: number;
  readonly contentType: string;
}

export interface ReceiptStorage {
  /** False when nothing is configured: the capture path still works. */
  readonly enabled: boolean;
  /** One line for the startup log, so what is live is never a guess. */
  readonly describe: string;
  put(input: { key: string; body: Uint8Array; contentType: string }): Promise<StoredObject>;
  /** A short-lived link. Null when storage is off or the object has expired. */
  linkTo(key: string, seconds?: number): Promise<string | null>;
  remove(key: string): Promise<void>;
  /**
   * Applies every retention rule to the bucket. Run once, at setup.
   *
   * Takes all the rules at once because R2 replaces the configuration rather
   * than merging into it — see `retentionRules`.
   */
  applyRetention(days?: { receipts?: number; backups?: number }): Promise<void>;
}

export interface R2Config {
  readonly accountId: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** Overridden in tests; otherwise derived from the account id. */
  readonly endpoint?: string | undefined;
  readonly retentionDays?: number | undefined;
  readonly backupDays?: number | undefined;
}

/**
 * The key an image is stored under.
 *
 * Grouped by ledger and month so a prefix listing is useful and a lifecycle
 * rule can target a prefix. Nothing identifying is in the path: a ledger id
 * is opaque, and an email never appears.
 */
export function receiptKey(input: {
  ledgerId: string;
  provenanceId: string;
  contentType: string;
  /** Injected rather than read from the clock, so a key is reproducible. */
  today: string;
}): string {
  const extension = input.contentType.includes('png')
    ? 'png'
    : input.contentType.includes('webp')
      ? 'webp'
      : input.contentType.includes('heic')
        ? 'heic'
        : 'jpg';

  return `receipts/${input.ledgerId}/${input.today.slice(0, 7)}/${input.provenanceId}.${extension}`;
}

/**
 * The key a nightly backup is stored under.
 *
 * The date is the whole name, so a second run on the same day overwrites the
 * first rather than doubling the bill, and a listing sorts chronologically on
 * its own. Grouped by year so a prefix listing stays short once this has been
 * running for a while.
 */
export function backupKey(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`A backup key needs a YYYY-MM-DD date, not ${JSON.stringify(date)}.`);
  }
  return `backups/${date.slice(0, 4)}/${date}.db.gz`;
}

/** The rule R2 is asked to enforce. Separated out so a test can read it. */
export function retentionRule(days: number): LifecycleRule {
  return {
    ID: `kiwi-receipts-${days}-day-expiry`,
    Status: 'Enabled',
    Filter: { Prefix: 'receipts/' },
    Expiration: { Days: days },
    AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
  };
}

/** The same, for the nightly backups, which live under their own prefix. */
export function backupRetentionRule(days: number): LifecycleRule {
  return {
    ID: `kiwi-backups-${days}-day-expiry`,
    Status: 'Enabled',
    Filter: { Prefix: 'backups/' },
    Expiration: { Days: days },
    AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
  };
}

/**
 * Every rule the bucket should have, together.
 *
 * PutBucketLifecycleConfiguration *replaces* the configuration rather than
 * adding to it, so sending one rule silently deletes the other — which would
 * mean either receipts that never expire or backups that never expire, and no
 * error either way. The only safe call is one that sends all of them.
 */
export function retentionRules(days: { receipts: number; backups: number }): LifecycleRule[] {
  return [retentionRule(days.receipts), backupRetentionRule(days.backups)];
}

/** What runs when nothing is configured, which is the repository's default. */
export function createNullStorage(reason = 'no R2 credentials set'): ReceiptStorage {
  return {
    enabled: false,
    describe: `receipts: not stored (${reason})`,
    async put() {
      throw new Error('Receipt storage is not configured.');
    },
    async linkTo() {
      return null;
    },
    async remove() {
      /* nothing was stored, so nothing is removed */
    },
    async applyRetention() {
      /* no bucket to apply it to */
    },
  };
}

export function createR2Storage(config: R2Config): ReceiptStorage {
  const endpoint = config.endpoint ?? `https://${config.accountId}.r2.cloudflarestorage.com`;
  const retentionDays = config.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const backupDays = config.backupDays ?? DEFAULT_BACKUP_DAYS;

  const client = new S3Client({
    // R2 has one region and calls it `auto`; the SDK insists on something.
    region: 'auto',
    endpoint,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });

  return {
    enabled: true,
    describe:
      `receipts: R2 bucket "${config.bucket}", deleted after ${retentionDays} days` +
      ` (backups kept ${backupDays})`,

    async put({ key, body, contentType }) {
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          // Read back through a presigned link, never rendered in a page.
          ContentDisposition: 'attachment',
        }),
      );
      return { key, bytes: body.byteLength, contentType };
    },

    async linkTo(key, seconds = DEFAULT_LINK_SECONDS) {
      return getSignedUrl(client, new GetObjectCommand({ Bucket: config.bucket, Key: key }), {
        expiresIn: seconds,
      });
    },

    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
    },

    async applyRetention(days = {}) {
      await client.send(
        new PutBucketLifecycleConfigurationCommand({
          Bucket: config.bucket,
          LifecycleConfiguration: {
            Rules: retentionRules({
              receipts: days.receipts ?? retentionDays,
              backups: days.backups ?? backupDays,
            }),
          },
        }),
      );
    },
  };
}

/**
 * Built from the environment. All four values or none: a half-configured
 * bucket is a runtime failure on the first upload, and this turns it into a
 * startup line that says what is missing.
 */
export function storageFromEnv(env: NodeJS.ProcessEnv = process.env): ReceiptStorage {
  const accountId = env['R2_ACCOUNT_ID'] ?? '';
  const bucket = env['R2_BUCKET'] ?? '';
  const accessKeyId = env['R2_ACCESS_KEY_ID'] ?? '';
  const secretAccessKey = env['R2_SECRET_ACCESS_KEY'] ?? '';

  const missing = Object.entries({
    R2_ACCOUNT_ID: accountId,
    R2_BUCKET: bucket,
    R2_ACCESS_KEY_ID: accessKeyId,
    R2_SECRET_ACCESS_KEY: secretAccessKey,
  })
    .filter(([, value]) => value === '')
    .map(([name]) => name);

  if (missing.length === 4) return createNullStorage('no R2 credentials set');
  if (missing.length > 0) return createNullStorage(`missing ${missing.join(', ')}`);

  const positive = (value: string | undefined, fallback: number): number => {
    const days = Number(value ?? fallback);
    return Number.isFinite(days) && days > 0 ? days : fallback;
  };

  return createR2Storage({
    accountId,
    bucket,
    accessKeyId,
    secretAccessKey,
    retentionDays: positive(env['R2_RETENTION_DAYS'], DEFAULT_RETENTION_DAYS),
    backupDays: positive(env['R2_BACKUP_DAYS'], DEFAULT_BACKUP_DAYS),
  });
}
