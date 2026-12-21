/**
 * Sending, and not sending.
 *
 * The cases that matter are the failures. A mail outage must not become a
 * sign-up outage, a half-configuration must not look like a working one, and
 * a log line must never carry somebody's address.
 */

import { BRAND } from '@kiwi/brand';
import { describe, expect, it, vi } from 'vitest';
import {
  accountDeleted,
  httpSender,
  isEmailAddress,
  noopSender,
  recordingSender,
  senderFromEnv,
  unsubscribeUrl,
  waitlistConfirmation,
  waitlistInvite,
} from '../src/index.ts';

const context = { siteUrl: 'https://kiwi.finance/' } as const;

describe('senderFromEnv', () => {
  it('sends nothing when nothing is configured', () => {
    const sender = senderFromEnv({});
    expect(sender.configured).toBe(false);
    expect(sender.describe).toMatch(/nothing is sent/);
  });

  it('refuses a half-configuration rather than guessing', async () => {
    // Mail that is accepted and never arrives is the worst of the three
    // outcomes, and it is what guessing a missing From produces.
    const noKey = senderFromEnv({ EMAIL_FROM: 'Kiwi <hello@kiwi.finance>' });
    expect(noKey.configured).toBe(false);
    expect(noKey.describe).toMatch(/EMAIL_API_KEY/);

    const noFrom = senderFromEnv({ EMAIL_API_KEY: 'k' });
    expect(noFrom.configured).toBe(false);
    expect(noFrom.describe).toMatch(/EMAIL_FROM/);
  });

  it('configures a sender when both are set', () => {
    const sender = senderFromEnv({
      EMAIL_API_KEY: 'k',
      EMAIL_FROM: 'Kiwi <hello@kiwi.finance>',
    });
    expect(sender.configured).toBe(true);
    expect(sender.describe).toContain('api.resend.com');
  });

  it('takes a different endpoint, so the provider is not baked in', () => {
    const sender = senderFromEnv({
      EMAIL_API_KEY: 'k',
      EMAIL_FROM: 'Kiwi <hello@kiwi.finance>',
      EMAIL_ENDPOINT: 'https://api.postmarkapp.com/email',
    });
    expect(sender.describe).toContain('api.postmarkapp.com');
  });
});

describe('noopSender', () => {
  it('reports that it did not send, rather than a cheerful success', async () => {
    expect(await noopSender().send({ to: 'a@b.com', subject: 's', text: 't' })).toMatchObject({
      sent: false,
    });
  });
});

describe('httpSender', () => {
  const message = { to: 'dave@example.com', subject: 'Hello', text: 'Hi', html: '<p>Hi</p>' };

  it('posts what the provider expects', async () => {
    const call = vi.fn(async () =>
      new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 }),
    );
    const sender = httpSender({ apiKey: 'k', from: 'Kiwi <hello@kiwi.finance>', fetch: call });

    const result = await sender.send({ ...message, idempotencyKey: 'once' });

    expect(result).toMatchObject({ sent: true, id: 'msg_1' });
    const init = (call.mock.calls[0] as unknown as [string, RequestInit])[1];
    const headers = init.headers as Record<string, string>;
    expect(headers['authorization']).toBe('Bearer k');
    expect(headers['idempotency-key']).toBe('once');
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ to: ['dave@example.com'], subject: 'Hello', text: 'Hi' });
  });

  it('does not throw when the provider is down', async () => {
    // A failed send must not fail what the user was doing. Somebody who joins
    // the waitlist has joined whether or not the confirmation reached them.
    const sender = httpSender({
      apiKey: 'k',
      from: 'Kiwi <hello@kiwi.finance>',
      fetch: (async () => {
        throw new Error('ECONNREFUSED');
      }) as unknown as typeof fetch,
    });

    await expect(sender.send(message)).resolves.toMatchObject({ sent: false });
  });

  it('does not throw when the provider refuses', async () => {
    const sender = httpSender({
      apiKey: 'k',
      from: 'Kiwi <hello@kiwi.finance>',
      fetch: (async () =>
        new Response('{"message":"dave@example.com is suppressed"}', {
          status: 422,
        })) as unknown as typeof fetch,
    });

    const result = await sender.send(message);
    expect(result.sent).toBe(false);
    // The status, never the body: a provider's error can quote the recipient
    // back, and this string goes into a log.
    expect(result.why).toBe('provider answered 422');
    expect(result.why).not.toContain('dave@example.com');
  });

  it('copes with a success that carries no id', async () => {
    const sender = httpSender({
      apiKey: 'k',
      from: 'Kiwi <hello@kiwi.finance>',
      fetch: (async () => new Response('not json', { status: 200 })) as unknown as typeof fetch,
    });
    expect(await sender.send(message)).toMatchObject({ sent: true });
  });
});

describe('recordingSender', () => {
  it('keeps what it was given', async () => {
    const sender = recordingSender();
    await sender.send({ to: 'a@b.com', subject: 's', text: 't' });
    expect(sender.sent).toHaveLength(1);
  });

  it('collapses the same message sent twice', async () => {
    const sender = recordingSender();
    const message = { to: 'a@b.com', subject: 's', text: 't', idempotencyKey: 'k' };
    await sender.send(message);
    const second = await sender.send(message);
    expect(second).toMatchObject({ sent: false, why: 'already sent' });
    expect(sender.sent).toHaveLength(1);
  });
});

describe('the messages', () => {
  const confirmation = waitlistConfirmation(context, { to: 'a@b.com', referralCode: 'KIWI42' });

  it('always has a text part', () => {
    // A screen reader, a watch, a terminal client and a spam filter all read
    // the text part. HTML-only mail is less accessible and more often junked.
    for (const message of [
      confirmation,
      waitlistInvite(context, { to: 'a@b.com', referralCode: 'KIWI42', inviteUrl: 'https://x' }),
      accountDeleted({ to: 'a@b.com' }),
    ]) {
      expect(message.text.length).toBeGreaterThan(40);
    }
  });

  it('offers a way out of the waitlist, in the text part as well as the HTML', () => {
    expect(confirmation.text).toContain('/unsubscribe?code=KIWI42');
    expect(confirmation.html).toContain('/unsubscribe?code=KIWI42');
  });

  it('sends no unsubscribe link with the deletion notice', () => {
    // There is nothing left to unsubscribe from, and this is the last message
    // the address will ever get.
    const message = accountDeleted({ to: 'a@b.com' });
    expect(message.text).not.toContain('unsubscribe');
    expect(message.html).not.toContain('unsubscribe');
  });

  it('carries the referral link rather than a position that will be stale', () => {
    // A queue position moves. A number that is wrong by the time it is read
    // is worse than no number.
    expect(confirmation.text).toContain('?r=KIWI42');
    expect(confirmation.text).not.toMatch(/you are number|position \d/i);
  });

  it('is idempotent per person', () => {
    expect(confirmation.idempotencyKey).toBe('waitlist-confirmation:KIWI42');
    expect(
      waitlistInvite(context, { to: 'a@b.com', referralCode: 'KIWI42', inviteUrl: 'https://x' })
        .idempotencyKey,
    ).toBe('waitlist-invite:KIWI42');
  });

  it('reads the product name from the brand file', () => {
    expect(confirmation.subject).toContain(BRAND.name);
  });

  it('escapes what it interpolates', () => {
    const nasty = unsubscribeUrl(context, '"><script>alert(1)</script>');
    expect(nasty).not.toContain('<script>');
    const message = waitlistConfirmation(context, {
      to: 'a@b.com',
      referralCode: '"><script>alert(1)</script>',
    });
    expect(message.html).not.toContain('<script>');
  });

  it('does not double the slash when the site URL has a trailing one', () => {
    expect(confirmation.text).not.toContain('finance//');
  });
});

describe('isEmailAddress', () => {
  it('accepts an ordinary address and rejects a typo', () => {
    expect(isEmailAddress('dave@example.com')).toBe(true);
    expect(isEmailAddress('dave@example')).toBe(false);
    expect(isEmailAddress('dave example.com')).toBe(false);
    expect(isEmailAddress('')).toBe(false);
    expect(isEmailAddress(42)).toBe(false);
  });

  it('rejects an address too long to be real', () => {
    expect(isEmailAddress(`${'a'.repeat(400)}@example.com`)).toBe(false);
  });
});
