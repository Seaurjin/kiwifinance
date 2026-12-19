/**
 * Errors and product events, over HTTP, with no SDK.
 *
 * Sentry and PostHog both take plain JSON over HTTPS. Calling them directly
 * costs about a hundred lines and buys three things an SDK does not: no
 * dependency to audit on a service that sees every error, a function that is
 * a no-op when unconfigured (so the demo and the tests stay offline), and a
 * single place to enforce the rule below.
 *
 * **The rule: no financial data leaves.** Not an amount, not a merchant, not
 * a note, not an email. A telemetry client that can see the ledger is a
 * second copy of the ledger in somebody else's database. What goes out is
 * counts, durations, error types and ids that mean nothing without the
 * database — and `redact` is applied to everything regardless, so forgetting
 * is not enough to leak.
 */

export interface TelemetryConfig {
  /** `https://<key>@<host>/<project>`. Absent means errors are logged only. */
  readonly sentryDsn?: string | undefined;
  /** PostHog project key. Absent means events are dropped. */
  readonly posthogKey?: string | undefined;
  readonly posthogHost?: string | undefined;
  readonly environment?: string | undefined;
  /** The build this is. Shown against every error. */
  readonly release?: string | undefined;
  readonly fetch?: typeof fetch | undefined;
  /** Where a no-op client says what it would have sent. */
  readonly log?: ((message: string) => void) | undefined;
}

/** Only these types may appear in a property value. */
export type Scalar = string | number | boolean | null;

export interface Telemetry {
  readonly enabled: { errors: boolean; events: boolean };
  /** One line for the startup log, so the running configuration is visible. */
  readonly describe: string;
  reportError(error: unknown, context?: Record<string, Scalar>): Promise<void>;
  capture(event: string, properties?: Record<string, Scalar>, distinctId?: string): Promise<void>;
}

/**
 * Keys whose values never leave, whatever a caller passes.
 *
 * Defence against a future edit, not against today's code: the call sites
 * below send counts. Someone adding `merchantName` to a context object in a
 * year should find it redacted rather than find it in Sentry.
 */
const FORBIDDEN = /amount|merchant|note|email|token|password|secret|key|currency|balance|name/i;

export function redact(properties: Record<string, Scalar>): Record<string, Scalar> {
  return Object.fromEntries(
    Object.entries(properties).map(([key, value]) =>
      FORBIDDEN.test(key) ? [key, '[redacted]'] : [key, value],
    ),
  );
}

interface Dsn {
  readonly host: string;
  readonly projectId: string;
  readonly publicKey: string;
}

export function parseDsn(dsn: string): Dsn | null {
  try {
    const url = new URL(dsn);
    const projectId = url.pathname.replace(/^\/+/, '');
    if (url.username === '' || projectId === '') return null;
    return { host: url.host, projectId, publicKey: url.username };
  } catch {
    return null;
  }
}

function messageOf(error: unknown): { type: string; value: string; stack?: string } {
  if (error instanceof Error) {
    return {
      type: error.name,
      value: error.message,
      ...(error.stack === undefined ? {} : { stack: error.stack }),
    };
  }
  return { type: 'Error', value: String(error) };
}

export function createTelemetry(config: TelemetryConfig = {}): Telemetry {
  const doFetch = (config.fetch ?? globalThis.fetch).bind(globalThis);
  const log = config.log ?? (() => {});
  const dsn = config.sentryDsn === undefined ? null : parseDsn(config.sentryDsn);
  const posthogKey = config.posthogKey ?? '';
  const posthogHost = (config.posthogHost ?? 'https://us.i.posthog.com').replace(/\/+$/, '');
  const environment = config.environment ?? 'development';

  const enabled = { errors: dsn !== null, events: posthogKey !== '' };

  return {
    enabled,

    describe: [
      dsn === null ? 'errors: local log only' : `errors: Sentry (${dsn.host})`,
      enabled.events ? `events: PostHog (${posthogHost})` : 'events: off',
    ].join(' · '),

    async reportError(error, context = {}) {
      const detail = messageOf(error);
      if (dsn === null) {
        log(`[error] ${detail.type}: ${detail.value}`);
        return;
      }

      // Sentry's envelope format: three newline-separated JSON documents.
      const eventId = crypto.randomUUID().replace(/-/g, '');
      const sentAt = new Date().toISOString();
      const event = {
        event_id: eventId,
        timestamp: sentAt,
        platform: 'node',
        environment,
        ...(config.release === undefined ? {} : { release: config.release }),
        exception: { values: [detail] },
        tags: redact(context),
      };

      const body = [
        JSON.stringify({ event_id: eventId, sent_at: sentAt }),
        JSON.stringify({ type: 'event' }),
        JSON.stringify(event),
      ].join('\n');

      try {
        await doFetch(`https://${dsn.host}/api/${dsn.projectId}/envelope/`, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-sentry-envelope',
            'x-sentry-auth': `Sentry sentry_version=7, sentry_key=${dsn.publicKey}, sentry_client=kiwi/1`,
          },
          body,
        });
      } catch {
        // Telemetry must never be the reason a request fails. The error it
        // was reporting has already been handled by the caller.
        log(`[error] could not reach Sentry: ${detail.type}`);
      }
    },

    async capture(event, properties = {}, distinctId = 'server') {
      if (!enabled.events) return;
      try {
        await doFetch(`${posthogHost}/capture/`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            api_key: posthogKey,
            event,
            distinct_id: distinctId,
            timestamp: new Date().toISOString(),
            properties: { environment, ...redact(properties) },
          }),
        });
      } catch {
        log(`[event] could not reach PostHog: ${event}`);
      }
    },
  };
}

/** Built from the environment, so nothing above it reads process.env. */
export function telemetryFromEnv(env: NodeJS.ProcessEnv = process.env): Telemetry {
  return createTelemetry({
    sentryDsn: env['SENTRY_DSN'],
    posthogKey: env['POSTHOG_KEY'],
    posthogHost: env['POSTHOG_HOST'],
    environment: env['NODE_ENV'] ?? 'development',
    release: env['GIT_COMMIT'],
    log: (message) => console.warn(message),
  });
}
