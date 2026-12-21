/**
 * The privacy policy and the terms, as drafts.
 *
 * App Store review will not look at a build without a privacy policy at a
 * URL that resolves, so these have to exist before submission rather than
 * after. They are written here, as data, for the same reason the segment
 * pages are: a legal page kept as hand-written HTML drifts from what the
 * software actually does, and the drift is invisible.
 *
 * **These are drafts and they say so on the page.** Four things in them are
 * decisions nobody but Dave can make — which company is the controller, which
 * country's law governs, what address complaints go to, and whether a
 * solicitor has read the result. Until those are made the pages carry a
 * banner, are `noindex`, and are not linked from anywhere. `LEGAL_STATUS` is
 * the one edit that changes that, and a test refuses to let it change while a
 * placeholder is still in the text.
 *
 * What is not a draft is the description of what the software does with
 * somebody's data. That part is written from the code — the tables in
 * `packages/ledger/src/schema.sql`, the retention in `@kiwi/storage`, the
 * fields `@kiwi/telemetry` strips — and it is the part a lawyer cannot write
 * for us. If the software changes, this file is wrong and the test suite will
 * not notice: that is the one soft spot here, and it is noted in `docs/12`.
 *
 * Nothing in this file is legal advice.
 */

import { BRAND } from '@kiwi/brand';

/**
 * The company that holds the data.
 *
 * Settled, so it is a constant rather than a blank. The Hong Kong company
 * registration number is not here: GDPR and the UK GDPR want the controller's
 * identity and contact details, which a registered name and a working inbox
 * give, and a number nobody has supplied would be a second blank for a field
 * that is not required. Add it here when it is to hand.
 */
export const ENTITY = 'QubitRise Limited, a company registered in Hong Kong';

/**
 * Whose law governs the terms, and whose courts hear a dispute.
 *
 * Hong Kong, which follows from where the company is registered rather than
 * from where the users are. Settled, so it is a constant rather than a blank.
 *
 * It does *not* decide what a consumer in the UK or the EU is entitled to.
 * Several of those protections override whatever a contract says, whichever
 * law it picks, and the clause that cites this says so — naming Hong Kong law
 * and stopping there would be a term that is unenforceable against exactly
 * the users the first market is made of.
 */
export const JURISDICTION = 'Hong Kong';

export type LegalStatus = 'draft' | 'in-force';

/**
 * Draft until Dave says otherwise.
 *
 * Flipping this to `'in-force'` removes the banner, allows indexing, and puts
 * the pages in the footer and the sitemap. The test suite blocks the flip
 * while any `[[PLACEHOLDER]]` is still in the text, so publishing a policy
 * that names no company is not something a hurried deploy can do.
 */
export const LEGAL_STATUS: LegalStatus = 'draft';

/** Something only Dave can decide, and what the text says until he has. */
export interface Decision {
  readonly placeholder: string;
  readonly what: string;
  readonly why: string;
}

export const DECISIONS: readonly Decision[] = [
  {
    placeholder: 'CONTACT',
    what: 'The address a privacy request, a complaint or a deletion request goes to.',
    why: 'It has to be a real inbox somebody reads within a month: that is the statutory deadline for a subject access request under the UK GDPR and the GDPR both.',
  },
  {
    placeholder: 'ADDRESS',
    // Which address is settled — the company's registered address in Hong
    // Kong. What is missing is only the literal text of it, which nobody has
    // typed out yet. It stays a placeholder rather than becoming a guess: an
    // address that is almost right is worse than a blank, because a blank
    // cannot send a statutory notice somewhere nobody reads.
    what: "The company's registered address in Hong Kong, written out in full.",
    why: 'Apple asks for one, and a commercial sender needs one in the footer of its mail in the US under CAN-SPAM. Decided; the exact text is still to be typed out.',
  },
];

export interface LegalClause {
  readonly heading: string;
  readonly body: readonly string[];
  /** Rendered as a list under the paragraphs, where one reads better. */
  readonly points?: readonly string[];
}

export interface LegalDocument {
  readonly path: 'privacy' | 'terms';
  readonly title: string;
  readonly h1: string;
  readonly description: string;
  /** The date the text last changed, not the date of the build. */
  readonly updated: string;
  /** Said plainly, before the clauses, because almost nobody reads the clauses. */
  readonly summary: readonly string[];
  readonly clauses: readonly LegalClause[];
}

const UPDATED = '2026-12-21';

/**
 * What is held, why, for how long, and who else sees it.
 *
 * Written from the schema rather than from a template. Every category below
 * is a table or a field that exists today; nothing is listed because a
 * generator suggested it, and nothing that exists is left out.
 */
export const PRIVACY: LegalDocument = {
  path: 'privacy',
  title: `Privacy policy — ${BRAND.name}`,
  description:
    'What this app holds about you, why, for how long, and who else sees it. Written from the database schema rather than from a template.',
  h1: 'Privacy policy',
  updated: UPDATED,
  summary: [
    `Your transactions are yours. ${BRAND.shortName} holds them so it can show them back to you, and for no other purpose. They are not sold, not shared with advertisers, and not used to train anybody's model.`,
    'You can export everything, at any time, free, and the export is the whole thing rather than a summary. You can delete your account from inside the app and the rows are actually deleted, not flagged.',
    'The parts that would surprise you are in here too: a receipt you ask to be read is sent to a model provider to be read, error reports leave this service, and a backup of the database sits in object storage for thirty days.',
  ],
  clauses: [
    {
      heading: 'Who holds it',
      body: [
        `${ENTITY} is the controller of the personal data described here. Write to [[CONTACT]] about any of it, including to ask for a copy, a correction or a deletion.`,
        'A request is answered within one month. If it is refused — which happens only where the law allows it, for example a request to delete records the company is separately required to keep — the refusal says which exemption it rests on.',
      ],
    },
    {
      heading: 'What is held',
      body: [
        'Four kinds of thing, and nothing else:',
      ],
      points: [
        '**Your sign-in.** An email address, or an Apple account identifier. Where you sign in with Apple and use its private relay, the address held is the relay address and not your real one — that is Apple\'s doing and it is the better outcome.',
        '**Your books.** Every transaction you record: what you paid, in which currency, on what date, to whom, in which category, with whatever note you wrote. The exchange rate at the time and the figure it converted to, because a ledger that restates history when a rate moves is a ledger that misstates itself. Your accounts, your ledgers, your base currency.',
        '**What you asked for.** The reports you generated and the questions behind them, so they can be opened again.',
        '**Two facts about the account.** Which subscription is active, and the single answer to "how did you hear about this" if you gave one.',
      ],
    },
    {
      heading: 'Receipts, and the model that reads them',
      body: [
        'When you share a receipt, a screenshot or a photo, the text on it is sent to a model provider to be read into a draft transaction. The draft is shown to you and nothing is recorded until you confirm it.',
        'By default the image itself is not kept: it is read and discarded in the same request. Where you turn storage on, the original is deleted after thirty days.',
        'The model is given the receipt and nothing else. It holds no permission to read your other transactions, to write anything, or to call any part of this service. It is also not asked to do arithmetic — it reports which figures it found, and a deterministic engine computes every number you see. This is the product\'s first principle and it is also a privacy property: a model that cannot read your ledger cannot leak it.',
        'The provider is named in the app under Settings, because it will change. Its own terms govern what it does with text sent to it; the provider is chosen in part on whether those terms forbid training on it.',
      ],
    },
    {
      heading: 'Your own AI, over MCP',
      body: [
        'You can connect your own assistant — Claude, ChatGPT, or anything else that speaks MCP — to your ledger. When you do, that assistant reads what you allowed it to read, for as long as you leave the connection open, and the company behind it is then handling your data under its own policy rather than this one.',
        'A connection is read-only unless you make it otherwise. Every connection is listed in the app with what it has read, and revoking one takes effect immediately.',
      ],
    },
    {
      heading: 'What leaves this service',
      body: ['Four things, and each one is here because the alternative is worse:'],
      points: [
        '**Receipt text, to a model provider**, so that a receipt can be read at all. Covered above.',
        '**Errors, to an error-reporting service.** A stack trace and the route it happened on. Amounts, merchant names and email addresses are stripped before sending — there is a test that fails if a new field slips through.',
        '**Product events, to an analytics service.** That a capture happened, not what was captured. No amount, no merchant, no address.',
        '**A nightly backup, to object storage.** The whole database, encrypted in transit and at rest, kept for thirty days and then deleted. A deletion you requested is in the live database immediately and gone from the last backup within thirty days.',
      ],
    },
    {
      heading: 'Payment',
      body: [
        'A subscription bought in the iPhone app is bought from Apple. Apple takes the payment, holds the card, and tells this service only that an account is entitled to a plan. No card number, expiry or billing address ever reaches it.',
        'A subscription bought on the web goes through a payment processor on the same terms: it reports entitlement, and this service holds no payment instrument.',
      ],
    },
    {
      heading: 'How long it is kept',
      body: [
        'Your books are kept until you delete them or close the account, because that is the product: a ledger that quietly expires is not a ledger.',
      ],
      points: [
        'Receipt images: not kept at all by default; thirty days where you turn storage on.',
        'Backups: thirty days.',
        'Error reports and product events: as long as the service that holds them is configured to, which is ninety days.',
        'A waitlist address: until you leave the list, which deletes the row rather than flagging it, or until the list is closed.',
        'Everything else: until you delete the account, at which point it goes.',
      ],
    },
    {
      heading: 'Deleting the account',
      body: [
        'From inside the app, under Your account. It is a real delete of every row belonging to you — transactions, accounts, ledgers, reports, subscription record, the lot — and it cannot be undone.',
        'What it cannot delete is the sign-in itself, which is held by Apple or by your email provider rather than here. Remove it there if you want it gone too; the confirmation message says so.',
        'Export first if you want your data. The export is free and is not behind the paywall, and it never will be.',
      ],
    },
    {
      heading: 'Your rights',
      body: [
        `If you are in the UK or the EU: access, rectification, erasure, restriction, portability, and objection, under the UK GDPR and the GDPR. The lawful basis for holding your books is the contract between you and ${ENTITY} — the app cannot do its job without them. For error reports and product events it is legitimate interest, and you can object.`,
        'If you are in California: the right to know, to delete, and to opt out of sale. Nothing here is sold, so there is nothing to opt out of.',
        'Either way, the quickest route is the export button and the delete button, which do not require writing to anybody. Write to [[CONTACT]] for anything they do not cover, or complain to your data protection authority if the answer is unsatisfactory.',
      ],
    },
    {
      heading: 'Children',
      body: [
        'The app is not for under-13s and is not offered to them. An account found to belong to one is deleted.',
      ],
    },
    {
      heading: 'Changes',
      body: [
        'A material change is announced in the app and by email before it takes effect, not after. The date at the top of this page is the date the text last changed.',
        `[[ADDRESS]]`,
      ],
    },
  ],
};

/**
 * What the service promises and what it does not.
 *
 * The clause that matters most is the one about accuracy: an app that reads
 * receipts will misread one, and a terms page that implies otherwise is both
 * a lie and a liability.
 */
export const TERMS: LegalDocument = {
  path: 'terms',
  title: `Terms of use — ${BRAND.name}`,
  description:
    'What this service promises, what it does not, and what happens if you stop paying. Written to be read.',
  h1: 'Terms of use',
  updated: UPDATED,
  summary: [
    'Record what you spend; see it back. That is the deal.',
    `${BRAND.shortName} reads receipts and it will sometimes read one wrong. Every draft is shown to you before it is recorded, and what you confirm is yours.`,
    'Stop paying and you keep your data, your export and your manual entry. The free tier is smaller, not punitive.',
  ],
  clauses: [
    {
      heading: 'The agreement',
      body: [
        `These terms are between you and ${ENTITY}. Using the app means accepting them. If you do not, the app is not for you, and nothing obliges you to keep an account.`,
      ],
    },
    {
      heading: 'What you need',
      body: [
        'An account, which needs an email address or an Apple account, and to be 13 or over. One person per account. You are responsible for keeping your sign-in to yourself.',
      ],
    },
    {
      heading: 'What the software does, and what it gets wrong',
      body: [
        'It reads a receipt into a draft transaction. It will sometimes read a figure wrong, a date wrong, or a merchant wrong — this is the nature of reading a photograph of a crumpled piece of paper, and no amount of engineering removes it.',
        'Every draft is shown before it is recorded. Confirming it is your decision, and the record that results is yours: this service does not warrant that the figures in your ledger are correct, because they are the figures you confirmed.',
        'Reports are computed from those figures by a deterministic engine, not estimated by a model, and every number opens onto the transactions behind it. A report is therefore exactly as accurate as what you put in.',
      ],
    },
    {
      heading: 'It is not advice',
      body: [
        `${BRAND.shortName} is a record-keeping tool. Nothing in it is financial, tax, accounting, investment or legal advice, and none of it is prepared by a person qualified to give any of those. A report is not a tax return and is not a set of accounts.`,
        'Check figures that matter with somebody qualified before you rely on them.',
      ],
    },
    {
      heading: 'Paying',
      body: [
        'Plans and prices are shown in the app before you buy. A subscription bought in the iPhone app is a purchase from Apple, under Apple\'s terms: it renews until cancelled, is cancelled in the App Store rather than here, and is refunded by Apple rather than here.',
        'A subscription bought on the web renews until cancelled and is cancelled from the account page. Where the law gives you a right to cancel or a right to a refund, these terms do not take it away — in the UK and EU in particular, several such rights cannot be contracted out of and are not.',
        'Prices can change. An existing subscription keeps its price until it is cancelled, and a change is announced before the renewal it applies to.',
      ],
    },
    {
      heading: 'What stopping paying does not do',
      body: [
        'It does not touch your data. A lapsed subscription drops the account to the free tier: smaller allowances, not a locked ledger.',
      ],
      points: [
        'Export stays free and complete, always.',
        'Manual entry stays unlimited, always.',
        'Reading your own data stays free, always.',
        'Deleting the account stays available, always.',
      ],
    },
    {
      heading: 'What you may not do',
      body: [
        'The usual, and nothing surprising: do not break the law with it, do not try to reach somebody else\'s ledger, do not attack the service or work around its limits, and do not resell access to it.',
        'Automated access is welcome through the documented MCP interface and the export, which is what they are for. Scraping the app instead is not.',
      ],
    },
    {
      heading: 'Interruptions',
      body: [
        'The service will be down sometimes. It is run carefully and backed up nightly, but no uptime is promised and none should be inferred from the fact that it has been up.',
        'Keep your own copy of anything you cannot afford to lose. The export exists for that, and it is one button.',
      ],
    },
    {
      heading: 'Ending it',
      body: [
        'You can delete your account at any time, from inside the app, and it is a real delete.',
        'An account can be closed from this side for a serious or repeated breach of these terms. Where that happens and the circumstances allow it, you get notice and a chance to export first.',
      ],
    },
    {
      heading: 'Liability',
      body: [
        'Nothing here limits liability for death or personal injury caused by negligence, for fraud, or for anything else the law does not permit to be limited — and in several of the countries this app is sold in, that list is longer than the one in the next sentence.',
        'Subject to that, liability for any claim arising out of the service is limited to the amount you paid for it in the twelve months before the claim, and does not extend to lost profit, lost data or indirect loss.',
      ],
    },
    {
      heading: 'Changes, and the law that applies',
      body: [
        'These terms can change. A material change is announced in the app before it takes effect, and continuing to use the service afterwards accepts it.',
        `The agreement is governed by the law of ${JURISDICTION}, whose courts have jurisdiction — except that if you are a consumer resident elsewhere, you keep the protections of your own country's law and may sue where you live.`,
        `Questions: [[CONTACT]]. [[ADDRESS]]`,
      ],
    },
  ],
};

export const LEGAL_DOCUMENTS: readonly LegalDocument[] = [PRIVACY, TERMS];

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** `**bold**` only — the one piece of markup the clause lists need. */
function inlineMarkup(value: string): string {
  return escapeHtml(value).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}

/**
 * A placeholder, rendered so it cannot be missed.
 *
 * In a draft it becomes a marked blank with the decision's name in it. The
 * alternative — a plausible-looking company name as a default — is how
 * a draft gets published by accident, because it reads as finished.
 */
function fillPlaceholders(html: string, status: LegalStatus): string {
  return html.replace(/\[\[([A-Z_]+)\]\]/g, (match, name: string) =>
    status === 'draft'
      ? `<mark class="todo" title="A decision nobody but the operator can make">${escapeHtml(name)}</mark>`
      : match,
  );
}

export interface LegalRenderOptions {
  readonly stylesheets?: readonly string[];
  readonly status?: LegalStatus;
  readonly siteUrl?: string;
}

/** Every placeholder still in a document, which is what blocks publishing. */
export function unmadeDecisions(document: LegalDocument): string[] {
  const text = [
    ...document.summary,
    ...document.clauses.flatMap((clause) => [...clause.body, ...(clause.points ?? [])]),
  ].join('\n');

  return [...new Set(text.match(/\[\[([A-Z_]+)\]\]/g) ?? [])].sort();
}

/** One legal page as static HTML. */
export function legalHtml(document: LegalDocument, options: LegalRenderOptions = {}): string {
  const status = options.status ?? LEGAL_STATUS;
  const styles = (options.stylesheets ?? [])
    .map((href) => `<link rel="stylesheet" href="${escapeHtml(href)}" />`)
    .join('\n    ');

  const banner =
    status === 'in-force'
      ? ''
      : `
      <aside class="draft">
        <p>
          <strong>Draft — not in force.</strong> This text has not been reviewed by a solicitor
          and the blanks below are decisions that have not been made. It is published here so it
          can be read and corrected, and it does not bind anybody.
        </p>
      </aside>`;

  const clauses = document.clauses
    .map((clause) => {
      const paragraphs = clause.body.map((text) => `<p>${inlineMarkup(text)}</p>`).join('\n        ');
      const points =
        clause.points === undefined
          ? ''
          : `\n        <ul>\n          ${clause.points
              .map((point) => `<li>${inlineMarkup(point)}</li>`)
              .join('\n          ')}\n        </ul>`;

      return `
      <section>
        <h2>${escapeHtml(clause.heading)}</h2>
        ${paragraphs}${points}
      </section>`;
    })
    .join('');

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>${escapeHtml(document.title)}</title>
    <meta name="description" content="${escapeHtml(document.description)}" />
    ${status === 'in-force' ? '' : '<meta name="robots" content="noindex, nofollow" />'}
    ${styles}
  </head>
  <body>
    <main id="root" class="prose legal">
      <header class="hero">
        <p class="eyebrow"><a href="/">${escapeHtml(BRAND.name)}</a></p>
        <h1>${escapeHtml(document.h1)}</h1>
        <p class="fine">Last changed ${escapeHtml(document.updated)}</p>
      </header>${banner}
      <section class="summary">
        <h2>In short</h2>
        ${document.summary.map((text) => `<p>${inlineMarkup(text)}</p>`).join('\n        ')}
      </section>${clauses}
      <footer>
        <p><a href="/">${escapeHtml(BRAND.name)}</a> · <a href="/privacy/">Privacy</a> · <a href="/terms/">Terms</a></p>
      </footer>
    </main>
  </body>
</html>
`;

  return fillPlaceholders(html, status);
}
