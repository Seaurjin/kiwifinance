/**
 * The property that matters here is a negative one: nothing about anybody's
 * money leaves the process. Most of this file is about what is *not* sent.
 */

import { createTelemetry, parseDsn, redact } from '@kiwi/telemetry';
import { describe, expect, it, vi } from 'vitest';

const DSN = 'https://abc123@o1.ingest.sentry.io/456';

function stub() {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => ({ ok: true } as Response));
}

describe('with nothing configured', () => {
  it('does nothing, loudly enough to see in a log', async () => {
    const lines: string[] = [];
    const fetchImpl = stub();
    const telemetry = createTelemetry({ fetch: fetchImpl, log: (line) => lines.push(line) });

    await telemetry.reportError(new Error('boom'));
    await telemetry.capture('something_happened');

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(lines).toEqual(['[error] Error: boom']);
    expect(telemetry.enabled).toEqual({ errors: false, events: false });
  });
});

describe('errors', () => {
  it('sends a Sentry envelope with the exception in it', async () => {
    const fetchImpl = stub();
    const telemetry = createTelemetry({ sentryDsn: DSN, fetch: fetchImpl, release: 'abc1234' });

    await telemetry.reportError(new TypeError('bad input'), { route: '/api/ledgers' });

    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(String(url)).toBe('https://o1.ingest.sentry.io/api/456/envelope/');
    expect((init?.headers as Record<string, string>)['x-sentry-auth']).toContain('sentry_key=abc123');

    const [, , event] = String(init?.body).split('\n').map((line) => JSON.parse(line));
    expect(event.exception.values[0]).toMatchObject({ type: 'TypeError', value: 'bad input' });
    expect(event.release).toBe('abc1234');
    expect(event.tags.route).toBe('/api/ledgers');
  });

  it('never fails the request it was reporting on', async () => {
    const telemetry = createTelemetry({
      sentryDsn: DSN,
      fetch: (async () => {
        throw new Error('network down');
      }) as unknown as typeof fetch,
      log: () => {},
    });

    await expect(telemetry.reportError(new Error('boom'))).resolves.toBeUndefined();
  });
});

describe('events', () => {
  it('sends a PostHog capture with the environment attached', async () => {
    const fetchImpl = stub();
    const telemetry = createTelemetry({
      posthogKey: 'phc_test',
      fetch: fetchImpl,
      environment: 'production',
    });

    await telemetry.capture('capture_committed', { drafts: 3 }, 'user-1');

    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({
      api_key: 'phc_test',
      event: 'capture_committed',
      distinct_id: 'user-1',
      properties: { drafts: 3, environment: 'production' },
    });
  });
});

describe('redaction', () => {
  it('drops anything whose name suggests it is about money or a person', () => {
    // Defence against a future edit, not against today's call sites.
    expect(
      redact({
        drafts: 3,
        amountMinor: -4500,
        merchantName: 'FairPrice',
        currency: 'SGD',
        email: 'dave@example.com',
        apiKey: 'secret',
        route: '/api/ledgers',
      }),
    ).toEqual({
      drafts: 3,
      amountMinor: '[redacted]',
      merchantName: '[redacted]',
      currency: '[redacted]',
      email: '[redacted]',
      apiKey: '[redacted]',
      route: '/api/ledgers',
    });
  });

  it('applies to error context as well as events', async () => {
    const fetchImpl = stub();
    const telemetry = createTelemetry({ sentryDsn: DSN, fetch: fetchImpl });

    await telemetry.reportError(new Error('x'), { merchantName: 'FairPrice', status: 500 });

    const [, , event] = String(fetchImpl.mock.calls[0]?.[1]?.body)
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(event.tags).toEqual({ merchantName: '[redacted]', status: 500 });
  });
});

describe('parsing a DSN', () => {
  it('pulls out the host, project and key', () => {
    expect(parseDsn(DSN)).toEqual({
      host: 'o1.ingest.sentry.io',
      projectId: '456',
      publicKey: 'abc123',
    });
  });

  it('returns null for something that is not one, rather than half-working', () => {
    expect(parseDsn('not a url')).toBeNull();
    expect(parseDsn('https://o1.ingest.sentry.io/456')).toBeNull();
    expect(parseDsn('https://abc@o1.ingest.sentry.io')).toBeNull();
  });
});
