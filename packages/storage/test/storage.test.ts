/**
 * What can be checked without an R2 account: the key layout, the retention
 * rule, and the behaviour when nothing is configured — which is the state the
 * repository ships in and the one the tests run under.
 *
 * What cannot: that a signed request is accepted. Signature V4 fails with a
 * 403 and no explanation, and there is no bucket here to try it against. That
 * is the first thing to check once the keys exist.
 */

import {
  DEFAULT_RETENTION_DAYS,
  createNullStorage,
  receiptKey,
  retentionRule,
  storageFromEnv,
} from '@kiwi/storage';
import { describe, expect, it } from 'vitest';

describe('the key an image is stored under', () => {
  it('groups by ledger and month, and carries no identity', () => {
    const key = receiptKey({
      ledgerId: 'led-1',
      provenanceId: 'prov-9',
      contentType: 'image/png',
      today: '2026-12-19',
    });

    expect(key).toBe('receipts/led-1/2026-12/prov-9.png');
    expect(key).not.toMatch(/@/);
  });

  it('gives the file the extension its type implies', () => {
    const of = (contentType: string) =>
      receiptKey({ ledgerId: 'l', provenanceId: 'p', contentType, today: '2026-12-19' }).split('.').pop();

    expect(of('image/png')).toBe('png');
    expect(of('image/webp')).toBe('webp');
    expect(of('image/heic')).toBe('heic');
    expect(of('image/jpeg')).toBe('jpg');
    expect(of('application/octet-stream')).toBe('jpg');
  });

  it('is reproducible, because the date is passed in rather than read', () => {
    const input = { ledgerId: 'l', provenanceId: 'p', contentType: 'image/png', today: '2026-01-02' };
    expect(receiptKey(input)).toBe(receiptKey(input));
  });
});

describe('the retention rule', () => {
  it('expires receipts after thirty days by default (NFR-S-04)', () => {
    const rule = retentionRule(DEFAULT_RETENTION_DAYS);
    expect(DEFAULT_RETENTION_DAYS).toBe(30);
    expect(rule).toMatchObject({
      Status: 'Enabled',
      Filter: { Prefix: 'receipts/' },
      Expiration: { Days: 30 },
    });
  });

  it('cleans up abandoned uploads too, which otherwise bill forever', () => {
    expect(retentionRule(30).AbortIncompleteMultipartUpload).toEqual({ DaysAfterInitiation: 1 });
  });
});

describe('with nothing configured', () => {
  it('is a working no-op rather than a crash', async () => {
    const storage = createNullStorage();

    expect(storage.enabled).toBe(false);
    expect(await storage.linkTo('anything')).toBeNull();
    await expect(storage.remove('anything')).resolves.toBeUndefined();
    await expect(storage.applyRetention()).resolves.toBeUndefined();
  });

  it('refuses a write loudly, because silently dropping a receipt is worse', async () => {
    await expect(
      createNullStorage().put({ key: 'k', body: new Uint8Array(), contentType: 'image/png' }),
    ).rejects.toThrow(/not configured/);
  });
});

describe('reading the environment', () => {
  const full = {
    R2_ACCOUNT_ID: 'acc',
    R2_BUCKET: 'kiwi-receipts',
    R2_ACCESS_KEY_ID: 'key',
    R2_SECRET_ACCESS_KEY: 'secret',
  } as NodeJS.ProcessEnv;

  it('turns storage on when all four values are there', () => {
    const storage = storageFromEnv(full);
    expect(storage.enabled).toBe(true);
    expect(storage.describe).toContain('kiwi-receipts');
    expect(storage.describe).toContain('30 days');
  });

  it('says which value is missing rather than failing on the first upload', () => {
    const storage = storageFromEnv({ ...full, R2_SECRET_ACCESS_KEY: '' } as NodeJS.ProcessEnv);
    expect(storage.enabled).toBe(false);
    expect(storage.describe).toContain('R2_SECRET_ACCESS_KEY');
  });

  it('is off, and says so neutrally, when nothing is set at all', () => {
    const storage = storageFromEnv({} as NodeJS.ProcessEnv);
    expect(storage.enabled).toBe(false);
    expect(storage.describe).toContain('no R2 credentials set');
  });

  it('takes a shorter retention but ignores a nonsensical one', () => {
    expect(storageFromEnv({ ...full, R2_RETENTION_DAYS: '7' } as NodeJS.ProcessEnv).describe).toContain('7 days');
    expect(storageFromEnv({ ...full, R2_RETENTION_DAYS: 'soon' } as NodeJS.ProcessEnv).describe).toContain('30 days');
    expect(storageFromEnv({ ...full, R2_RETENTION_DAYS: '-1' } as NodeJS.ProcessEnv).describe).toContain('30 days');
  });
});
