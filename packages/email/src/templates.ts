/**
 * The messages Kiwi actually sends.
 *
 * Four of them, written as data rather than as strings assembled inside a
 * route handler. Writing them here means they can be read without running
 * anything, tested without a provider, and changed by somebody who is not
 * reading the API's code.
 *
 * Every one carries a way out. The waitlist is not a transactional list — a
 * person who joined in January and hears nothing until March has every right
 * to leave, and making them hunt for how is both rude and, for a commercial
 * sender, against the law in most of the markets Kiwi is aimed at. The
 * unsubscribe link is built from the referral code the person already has, so
 * leaving needs no account and no password.
 */

import { BRAND } from '@kiwi/brand';
import type { EmailMessage } from './types.ts';

export interface TemplateContext {
  /** Where the landing site lives, without a trailing slash. */
  readonly siteUrl: string;
}

function trimUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

function unsubscribeUrl(context: TemplateContext, code: string): string {
  return `${trimUrl(context.siteUrl)}/unsubscribe?code=${encodeURIComponent(code)}`;
}

/**
 * A plain-text signature with the way out in it.
 *
 * Kept out of the HTML-only path on purpose: a person reading the text part
 * must be able to leave without rendering anything.
 */
function footer(context: TemplateContext, code: string): string {
  return [
    '',
    '—',
    `${BRAND.name}`,
    `Not interested any more? ${unsubscribeUrl(context, code)}`,
  ].join('\n');
}

/**
 * Escaped before interpolation, every time.
 *
 * The values here are a referral code and a URL we built, so nothing in them
 * is dangerous today. The reason to escape anyway is that the next template
 * someone adds will interpolate a merchant name off a receipt, and the habit
 * is what makes that safe rather than the review that might catch it.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function wrap(context: TemplateContext, code: string, body: string): string {
  return [
    '<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,',
    "'Segoe UI',sans-serif;line-height:1.55;color:#1b1b1b;max-width:34em;margin:0 auto;padding:24px\">",
    body,
    '<hr style="border:none;border-top:1px solid #ddd;margin:28px 0">',
    `<p style="font-size:12px;color:#666">${escapeHtml(BRAND.name)} · `,
    `<a href="${escapeHtml(unsubscribeUrl(context, code))}" style="color:#666">unsubscribe</a></p>`,
    '</body></html>',
  ].join('');
}

/**
 * "You're on the list", with the referral code.
 *
 * Sent the moment somebody joins, because the gap between joining and hearing
 * anything is where a waitlist loses people — and because the referral code
 * is only useful if they have it in front of them. The position is
 * deliberately not in here: it moves, and a number that is wrong by the time
 * it is read is worse than no number.
 */
export function waitlistConfirmation(
  context: TemplateContext,
  input: { to: string; referralCode: string },
): EmailMessage {
  const share = `${trimUrl(context.siteUrl)}/?r=${encodeURIComponent(input.referralCode)}`;

  const text = [
    `You're on the list for ${BRAND.name}.`,
    '',
    'We are building a way to record what you spend in one tap — a screenshot,',
    'a photo, a forwarded receipt, or a sentence — and to ask your own questions',
    'of the result. You will hear from us when there is something to try, and not',
    'otherwise.',
    '',
    `Your invite link: ${share}`,
    'Anybody who joins through it moves you both up.',
    footer(context, input.referralCode),
  ].join('\n');

  const html = wrap(
    context,
    input.referralCode,
    [
      `<p>You're on the list for <strong>${escapeHtml(BRAND.name)}</strong>.</p>`,
      '<p>We are building a way to record what you spend in one tap — a screenshot, ',
      'a photo, a forwarded receipt, or a sentence — and to ask your own questions of ',
      'the result. You will hear from us when there is something to try, and not otherwise.</p>',
      `<p>Your invite link:<br><a href="${escapeHtml(share)}">${escapeHtml(share)}</a><br>`,
      '<span style="color:#666">Anybody who joins through it moves you both up.</span></p>',
    ].join(''),
  );

  return {
    to: input.to,
    subject: `You're on the list for ${BRAND.name}`,
    text,
    html,
    // One confirmation per person, however many times the form is submitted.
    idempotencyKey: `waitlist-confirmation:${input.referralCode}`,
  };
}

/** "You're in" — the one that matters, so it is short and has one link. */
export function waitlistInvite(
  context: TemplateContext,
  input: { to: string; referralCode: string; inviteUrl: string },
): EmailMessage {
  const text = [
    `${BRAND.name} is ready for you.`,
    '',
    `Open it here: ${input.inviteUrl}`,
    '',
    'It works on the web straight away. The iPhone app is a separate download,',
    'and the link above will point you at it.',
    '',
    'If something is wrong, reply to this message — a person reads it.',
    footer(context, input.referralCode),
  ].join('\n');

  const html = wrap(
    context,
    input.referralCode,
    [
      `<p><strong>${escapeHtml(BRAND.name)}</strong> is ready for you.</p>`,
      `<p><a href="${escapeHtml(input.inviteUrl)}">${escapeHtml(input.inviteUrl)}</a></p>`,
      '<p>It works on the web straight away. The iPhone app is a separate download, ',
      'and the link above will point you at it.</p>',
      '<p>If something is wrong, reply to this message — a person reads it.</p>',
    ].join(''),
  );

  return {
    to: input.to,
    subject: `${BRAND.name} is ready for you`,
    text,
    html,
    idempotencyKey: `waitlist-invite:${input.referralCode}`,
  };
}

/**
 * Confirmation that an account was deleted.
 *
 * Sent after the fact, to an address whose rows are already gone. It exists
 * because "did that work?" is the question somebody asks ten minutes later,
 * and because a deletion with no acknowledgement is indistinguishable from a
 * deletion that silently failed.
 *
 * It carries no unsubscribe link, and that is correct: there is nothing left
 * to unsubscribe from, and this is the last message the address will get.
 */
export function accountDeleted(input: { to: string }): EmailMessage {
  const text = [
    `Your ${BRAND.name} account has been deleted.`,
    '',
    'Every transaction, report and setting is gone from our servers and cannot',
    'be recovered. We have kept nothing.',
    '',
    'Your sign-in itself is held by Apple or by your email provider rather than',
    'by us, so remove it there if you want it gone too.',
    '',
    `— ${BRAND.name}`,
  ].join('\n');

  return {
    to: input.to,
    subject: `Your ${BRAND.name} account has been deleted`,
    text,
    html: [
      '<!doctype html><html><body style="font-family:-apple-system,sans-serif;line-height:1.55;',
      'max-width:34em;margin:0 auto;padding:24px">',
      `<p>Your <strong>${escapeHtml(BRAND.name)}</strong> account has been deleted.</p>`,
      '<p>Every transaction, report and setting is gone from our servers and cannot be ',
      'recovered. We have kept nothing.</p>',
      '<p>Your sign-in itself is held by Apple or by your email provider rather than by us, ',
      'so remove it there if you want it gone too.</p>',
      '</body></html>',
    ].join(''),
  };
}

export { escapeHtml, unsubscribeUrl };
