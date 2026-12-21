/**
 * What the App Store page says.
 *
 * Here rather than in a document because App Store Connect refuses a field
 * that is one character over its limit, and discovering that in the
 * submission form — at the end of a day spent on a build — is a bad place to
 * find out. A test counts every field against Apple's limits, so the copy is
 * either submittable or the suite is red.
 *
 * Here rather than anywhere else because this package is where the product's
 * name lives. The listing is the name's largest public use, and the one place
 * where the rename guarantee would most obviously break if the copy were
 * typed out somewhere else.
 *
 * **It is a draft.** Nobody has A/B tested it, because there is nothing to
 * test against yet. What it is written to do is say what the product actually
 * does, in the words somebody would use to search for it, without claiming
 * anything the software does not do — which is both the honest thing and the
 * thing least likely to come back as a one-star review saying it lied.
 */

import { BRAND } from './index.ts';

/** Apple's limits, as of the 2026 App Store Connect. */
export const LIMITS = {
  name: 30,
  subtitle: 30,
  promotionalText: 170,
  description: 4000,
  keywords: 100,
  whatsNew: 4000,
  /** Not Apple's, ours: a caption longer than this is unreadable on a phone. */
  caption: 52,
} as const;

/**
 * The name, with the thing it is.
 *
 * The App Store indexes the name heavily, and "Kiwi Finance" alone tells
 * somebody searching for an expense tracker nothing. The suffix is what makes
 * it findable; the brand is what makes it memorable, and it goes first.
 */
export const APP_NAME = `${BRAND.name}: Expense Tracker`;

/**
 * The subtitle, which is indexed as heavily as the name.
 *
 * It is the one line that has to carry the product's actual difference. "AI
 * expense tracker" is what fifty other apps say; what this one does is read a
 * receipt and then answer questions about what it read.
 */
export const SUBTITLE = 'Snap a receipt. Ask anything.';

/**
 * Keywords, per market.
 *
 * One hundred characters, comma-separated, no spaces after the commas —
 * a space costs a character and buys nothing. Words already in the name or
 * the subtitle are left out: Apple indexes those separately and repeating
 * them wastes the field.
 *
 * The markets differ where their vocabulary does and nowhere else: VAT in
 * Britain, GST in Canada and Australia, an ABN in Australia, and both
 * currency codes in Canada because enough people there are paid in one and
 * spend in the other.
 *
 * `receipt` is absent on purpose although it is the obvious word — it is
 * already in the subtitle, which Apple indexes separately, and spending
 * characters on it again buys nothing. A test enforces that.
 */
export const KEYWORDS: Readonly<Record<string, string>> = {
  'en-US': 'budget,spending,money,scanner,bills,multi currency,ai,export,mcp,travel,invoice,cash',
  'en-GB': 'budget,spending,money,scanner,bills,multi currency,ai,vat,export,travel,invoice,cash',
  'en-CA': 'budget,spending,money,scanner,bills,multi currency,ai,cad,usd,gst,travel,invoice,cash',
  'en-AU': 'budget,spending,money,scanner,bills,multi currency,ai,gst,abn,export,travel,invoice',
};

/**
 * The 170 characters above the fold, changeable without a review.
 *
 * Which is what it is for: it is the only field that can be edited between
 * releases, so it holds whatever is most worth saying this month rather than
 * anything the product depends on.
 */
export const PROMOTIONAL_TEXT =
  'Share a receipt from anywhere and it is read, checked and waiting for you to confirm. ' +
  'Ask for a report in a sentence. Your data exports in full, free, always.';

/**
 * The description.
 *
 * Written on the assumption that almost nobody reads past the third line, so
 * the first three lines are the whole pitch and everything after them is for
 * the person who is already interested and looking for a reason not to
 * install it.
 *
 * The section about what it does not do is deliberate. An app that volunteers
 * its own limits reads as honest, and more usefully it filters out the person
 * who wanted bank sync and would have left a one-star review about it.
 */
export const DESCRIPTION = `Record what you spend in one tap. Share a receipt, a screenshot or a photo into ${BRAND.shortName} and it is read, checked, and waiting for you to confirm. Nothing is recorded until you say so.

Then ask it anything. "What did I spend on food in Tokyo?" — and the answer is computed, not guessed.

WHY THE NUMBERS ARE RIGHT

An AI chooses which figures to compute. A deterministic engine computes them. Every number on screen opens onto the transactions behind it, and any sentence whose figure the engine did not produce is rejected before you see it. This is the first rule the app is built on, not a feature added to it.

MULTI-CURRENCY FROM THE FIRST ROW

Every transaction stores what you paid, the rate at the time, and what that was in your own currency. Change your base currency and history is not quietly restated. A yen has no cents and nothing here assumes it does.

If you are paid in one currency and live in another, this is the part most apps get wrong.

YOUR DATA IS YOURS

Export everything, any time, free — the whole ledger, not a summary, and never behind the paywall. Connect your own Claude or ChatGPT over MCP and it reads only what you allow, read-only unless you say otherwise. Delete your account from inside the app and the rows are actually deleted.

CAPTURE, HOWEVER IT REACHES YOU

• Share any receipt from any app, straight into the share sheet
• Photograph a paper receipt
• Type a sentence: "coffee 4.50"
• A Home Screen widget with today's figure and one tap to add

WHAT IT DOES NOT DO

It does not connect to your bank. It does not sell your data. It does not guess at a figure and present it as fact.

PLANS

Free: 30 AI captures a month, unlimited manual entry, the standard reports, and a full export.

Plus: unlimited AI capture, multi-currency, and reports you write yourself in a sentence.

Pro: everything, plus MCP — connect your own AI directly to your ledger.

Subscriptions renew until cancelled and are managed in your App Store settings. Export, manual entry, reading your own data and deleting your account are free on every plan, and always will be.`;

/** The first release. */
export const WHATS_NEW = `The first version.

Capture by sharing a receipt, photographing one, or typing a sentence. Multi-currency from the first row. Standard reports, and reports you ask for in your own words. A full export whenever you want it, free.

If something is wrong, tell us — a person reads it.`;

export interface ScreenshotCaption {
  /** What the screenshot shows, for whoever takes it. */
  readonly shows: string;
  readonly caption: string;
}

/**
 * The captions, in order.
 *
 * The first two are what almost everybody sees — the store shows two or three
 * before anyone scrolls — so the first says what it does and the second says
 * why to trust it. The rest are for the person already swiping.
 */
export const SCREENSHOTS: readonly ScreenshotCaption[] = [
  {
    shows: 'The share sheet, mid-capture, with a receipt read into a draft',
    caption: 'Share a receipt. It reads it.',
  },
  {
    shows: 'A report with one figure tapped open, showing the transactions behind it',
    caption: 'Every number opens onto its rows',
  },
  {
    shows: 'A ledger with transactions in three currencies and a base-currency total',
    caption: 'Three currencies. One honest total.',
  },
  {
    shows: 'The question field, with a typed question and the report it produced',
    caption: 'Ask in a sentence. Get a report.',
  },
  {
    shows: 'The MCP connection screen, showing what an outside AI has read',
    caption: 'Connect your own AI. Read-only.',
  },
  {
    shows: 'The export screen, with the free-on-every-plan line visible',
    caption: 'Export everything. Free, always.',
  },
];

export interface ProductPage {
  /** The slug in the App Store Connect URL, and how the link is tracked. */
  readonly slug: string;
  /** Who this page is for, in one line, for whoever maintains it. */
  readonly audience: string;
  readonly promotionalText: string;
  readonly screenshots: readonly ScreenshotCaption[];
}

/**
 * Three custom product pages.
 *
 * A custom product page has its own screenshots, previews and promotional
 * text behind its own link — the rest of the listing is shared. So each one
 * is a different first screen for a different person arriving from a
 * different place, and the link is what makes the spend measurable.
 *
 * Three because that is how many audiences are distinct enough to be worth
 * separate screenshots. A fourth would be the same page with a different
 * adjective, which is the point at which this stops working.
 */
export const PRODUCT_PAGES: readonly ProductPage[] = [
  {
    slug: 'expats',
    audience: 'Paid in one currency, living in another. Finds us by searching for that.',
    promotionalText:
      'Paid in one currency, living in another? Every transaction keeps what you paid, ' +
      'the rate that day, and what it was in your own currency. History is not restated.',
    screenshots: [
      {
        shows: 'A ledger with GBP, EUR and JPY rows and a single base-currency total',
        caption: 'Three currencies. One honest total.',
      },
      {
        shows: 'A transaction open, showing the frozen rate and the date it was taken',
        caption: 'The rate it was, on the day it was',
      },
      {
        shows: 'A JPY transaction with no decimal places anywhere on screen',
        caption: 'A yen has no cents. It knows.',
      },
    ],
  },
  {
    slug: 'students',
    audience: 'Small amounts, often, in cash. Wants the free tier to be genuinely usable.',
    promotionalText:
      'Type "coffee 4.50" and it is recorded. Photograph the receipt if you would rather. ' +
      'Unlimited manual entry on the free plan, and no bank to connect.',
    screenshots: [
      {
        shows: 'The typed-sentence capture bar with "coffee 4.50" becoming a transaction',
        caption: 'Type it. Four words is enough.',
      },
      {
        shows: 'The Home Screen widget showing today\u2019s figure',
        caption: "Today's spend, on your Home Screen",
      },
      {
        shows: 'The plan screen with the free tier and its unlimited manual entry',
        caption: 'Free plan. Manual entry unlimited.',
      },
    ],
  },
  {
    slug: 'ai',
    audience: 'Already uses Claude or ChatGPT daily. Arrives from an MCP directory or a post.',
    promotionalText:
      'Connect your own Claude or ChatGPT to your ledger over MCP and ask it anything. ' +
      'Read-only unless you say otherwise, and every connection lists what it has read.',
    screenshots: [
      {
        shows: 'The MCP connection screen with one connection listed and its scope',
        caption: 'Your own AI, connected to your ledger',
      },
      {
        shows: 'The access log, showing what an outside AI read and when',
        caption: 'See exactly what it has read',
      },
      {
        shows: 'A report with the narrator guard visible, rejecting an unsupported figure',
        caption: 'The model never invents a number',
      },
    ],
  },
];
