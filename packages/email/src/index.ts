/**
 * Which sender is behind the interface.
 *
 * One function decides, from the environment, and nothing above it knows. The
 * default is a sender that sends nothing and says so — which is the state the
 * repository ships in, and the right default: a half-configured mailer that
 * silently drops mail is worse than one that never pretended.
 */

import type { EmailMessage, EmailSender, SendResult } from './types.ts';

export * from './types.ts';
export * from './templates.ts';

/**
 * Sends nothing, successfully.
 *
 * `sent: false` rather than `true`: the caller may want to log that a message
 * went nowhere, and a no-op that reports success is a no-op that hides a
 * misconfiguration in production.
 */
export function noopSender(why = 'no email provider is configured'): EmailSender {
  return {
    describe: `email: nothing is sent (${why})`,
    configured: false,
    async send(): Promise<SendResult> {
      return { sent: false, why };
    },
  };
}

/** Keeps what it was given, for tests and for the local demo. */
export function recordingSender(): EmailSender & { readonly sent: EmailMessage[] } {
  const sent: EmailMessage[] = [];
  return {
    describe: 'email: recorded in memory, not delivered',
    configured: true,
    sent,
    async send(message: EmailMessage): Promise<SendResult> {
      // The same key twice is the same message twice: a redeploy mid-send, or
      // a double-clicked button. Collapsing it here means the behaviour under
      // test matches what a provider's idempotency key does in production.
      if (
        message.idempotencyKey !== undefined &&
        sent.some((earlier) => earlier.idempotencyKey === message.idempotencyKey)
      ) {
        return { sent: false, why: 'already sent' };
      }
      sent.push(message);
      return { sent: true, id: `recorded-${sent.length}` };
    },
  };
}

export interface HttpSenderConfig {
  readonly apiKey: string;
  /** "Kiwi <hello@kiwi.finance>" — the From header, verbatim. */
  readonly from: string;
  readonly endpoint?: string;
  readonly fetch?: typeof fetch;
}

/**
 * A sender for a provider that takes JSON over HTTPS.
 *
 * Shaped for Resend, which is the smallest thing that works, and close enough
 * to Postmark, SendGrid and Loops that swapping is a field-name change rather
 * than a rewrite. SMTP, when somebody wants it, is a different adapter behind
 * the same interface — which is the whole point of there being an interface.
 *
 * It never throws. A failed send must not fail the thing the user was
 * actually doing: somebody joining the waitlist has joined whether or not the
 * confirmation reached them, and an exception here would turn a mail outage
 * into a sign-up outage.
 */
export function httpSender(config: HttpSenderConfig): EmailSender {
  const endpoint = config.endpoint ?? 'https://api.resend.com/emails';
  const call = config.fetch ?? fetch;

  return {
    describe: `email: HTTPS to ${new URL(endpoint).host}, from ${config.from}`,
    configured: true,
    async send(message: EmailMessage): Promise<SendResult> {
      try {
        const response = await call(endpoint, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${config.apiKey}`,
            'content-type': 'application/json',
            ...(message.idempotencyKey === undefined
              ? {}
              : { 'idempotency-key': message.idempotencyKey }),
          },
          body: JSON.stringify({
            from: config.from,
            to: [message.to],
            subject: message.subject,
            text: message.text,
            ...(message.html === undefined ? {} : { html: message.html }),
            ...(message.replyTo === undefined ? {} : { reply_to: message.replyTo }),
          }),
        });

        if (!response.ok) {
          // The status, not the body: a provider's error body can quote the
          // recipient back, and this string is going into a log.
          return { sent: false, why: `provider answered ${response.status}` };
        }

        const body = (await response.json().catch(() => ({}))) as { id?: unknown };
        return typeof body.id === 'string' ? { sent: true, id: body.id } : { sent: true };
      } catch (cause) {
        return {
          sent: false,
          why: cause instanceof Error ? cause.message : 'the provider could not be reached',
        };
      }
    },
  };
}

/**
 * The sender the environment asks for.
 *
 * `EMAIL_API_KEY` and `EMAIL_FROM` together turn it on; either alone is a
 * half-configuration and is refused rather than guessed at, because the
 * failure mode of guessing is mail that is accepted and never arrives.
 */
export function senderFromEnv(env: NodeJS.ProcessEnv = process.env): EmailSender {
  const apiKey = env['EMAIL_API_KEY'] ?? '';
  const from = env['EMAIL_FROM'] ?? '';
  const endpoint = env['EMAIL_ENDPOINT'];

  if (apiKey === '' && from === '') return noopSender();
  if (apiKey === '') return noopSender('EMAIL_FROM is set but EMAIL_API_KEY is not');
  if (from === '') return noopSender('EMAIL_API_KEY is set but EMAIL_FROM is not');

  return httpSender({
    apiKey,
    from,
    ...(endpoint === undefined || endpoint === '' ? {} : { endpoint }),
  });
}
