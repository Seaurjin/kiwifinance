/**
 * Sending an email, without naming who sends it.
 *
 * The product needs to send perhaps four kinds of message in its first year.
 * That is not enough to justify being tied to a vendor, and it is exactly
 * enough to be painful to untangle later — a `resend.emails.send(...)` call
 * sprinkled through route handlers is how a provider becomes permanent.
 *
 * So the API knows this interface and nothing else. Which provider is behind
 * it is one function's decision, read from the environment, and swapping
 * Resend for SMTP or SES later is a new file rather than a migration.
 */

export interface EmailAddress {
  readonly email: string;
  readonly name?: string;
}

export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  /**
   * Required, even when HTML is supplied. A text part is what a screen
   * reader, a watch, a terminal client and a spam filter all read; HTML-only
   * mail is both less accessible and more likely to be filed as junk.
   */
  readonly text: string;
  readonly html?: string;
  /**
   * A stable key for this exact message, when one exists.
   *
   * Providers use it to collapse retries. More importantly it is the thing
   * that stops a redeploy mid-send, or a double-clicked admin button, from
   * mailing the same person the same invitation twice.
   */
  readonly idempotencyKey?: string;
  /**
   * Where a reply goes, when it should not go to the no-reply sender.
   *
   * Worth setting on anything a person might answer. A message that cannot
   * be replied to is a message that teaches people not to reply.
   */
  readonly replyTo?: string;
}

export interface SendResult {
  readonly sent: boolean;
  /** The provider's id for the message, when it gave one. */
  readonly id?: string;
  /** Why not, when `sent` is false. Safe to log: carries no address. */
  readonly why?: string;
}

export interface EmailSender {
  /** For the startup log: which provider, or that there is none. */
  readonly describe: string;
  /** False when nothing is configured, so callers can skip the work. */
  readonly configured: boolean;
  send(message: EmailMessage): Promise<SendResult>;
}

/**
 * Enough to reject a typo, not enough to reject a real address.
 *
 * Deliberately the same rule the API uses on the waitlist. A stricter pattern
 * here would mean an address that could join the list and then silently never
 * receive anything, which is worse than refusing it at the door.
 */
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isEmailAddress(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 320 && EMAIL_PATTERN.test(value);
}
