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
  /** Applies the retention rule to the bucket. Run once, at setup. */
  applyRetention(days?: number): Promise<void>;
}

export interface R2Config {
  readonly accountId: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** Overridden in tests; otherwise derived from the account id. */
  readonly endpoint?: string | undefined;
  readonly retentionDays?: number | undefined;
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
    describe: `receipts: R2 bucket "${config.bucket}", deleted after ${retentionDays} days`,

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

    async applyRetention(days = retentionDays) {
      await client.send(
        new PutBucketLifecycleConfigurationCommand({
          Bucket: config.bucket,
          LifecycleConfiguration: { Rules: [retentionRule(days)] },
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

  const retention = Number(env['R2_RETENTION_DAYS'] ?? DEFAULT_RETENTION_DAYS);

  return createR2Storage({
    accountId,
    bucket,
    accessKeyId,
    secretAccessKey,
    retentionDays: Number.isFinite(retention) && retention > 0 ? retention : DEFAULT_RETENTION_DAYS,
  });
}
