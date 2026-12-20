/**
 * Every page on the marketing site, in one list.
 *
 * The list is the single source: the HTML, the sitemap and the internal links
 * are all generated from it. That is the point — a sitemap maintained by hand
 * drifts from the site within a month, and the failure is silent, because a
 * page missing from the sitemap looks exactly like a page nobody linked to.
 *
 * These are segment pages, not doorway pages. Each one answers a question
 * somebody actually types and says something true and specific about how this
 * product answers it; a set of near-identical pages with the keyword swapped
 * is the thing search engines demote, and it would also be a lie about what
 * the product does.
 *
 * The site URL is configuration, not a constant. The waitlist runs on
 * pages.dev until the domain is bought (early February, Dave's choice), and a
 * canonical tag pointing at a domain that does not resolve yet is worse than
 * no canonical tag at all.
 */

import { BRAND } from '@kiwi/brand';

/** Where the site is actually served from, today. */
export const SITE_URL = (
  (import.meta.env?.['VITE_SITE_URL'] as string | undefined) ?? 'https://kiwi-web-a12.pages.dev'
).replace(/\/+$/, '');

export interface FaqEntry {
  readonly question: string;
  readonly answer: string;
}

export interface Section {
  readonly heading: string;
  readonly body: readonly string[];
}

export interface Page {
  /** '' is the home page; anything else is a directory, so the URL has no .html. */
  readonly path: string;
  readonly title: string;
  readonly description: string;
  readonly h1: string;
  /** Short enough for a footer link; an h1 is written to be read, not listed. */
  readonly navLabel: string;
  readonly intro: string;
  readonly sections: readonly Section[];
  readonly faq: readonly FaqEntry[];
  /** Home carries the form at the top; a segment page carries it at the end. */
  readonly formAtTop: boolean;
  /** Sitemap weighting. Home is 1.0; the rest are genuinely less important. */
  readonly priority: string;
}

const HOME: Page = {
  path: '',
  title: `${BRAND.name} — ${BRAND.tagline}`,
  description:
    'Share a receipt and it is read, checked and waiting to confirm. Ask for a report in a sentence. Multi-currency from the first row, and your data exports in full, free.',
  h1: 'Record it in one tap.<br />Ask anything. Take it anywhere.',
  navLabel: 'Home',
  intro: `Share a receipt into ${BRAND.shortName} and it is read, checked and waiting for you to confirm. Ask for a report in a sentence and the engine computes it — the words around the figures are checked against the figures.`,
  sections: [],
  faq: [
    {
      question: 'Does the AI work out my totals?',
      answer:
        'No, and that is deliberate. The model chooses which figures to compute; a deterministic engine computes them. Every number on screen opens onto the transactions behind it, and any sentence whose figure the engine did not produce is rejected before you see it.',
    },
    {
      question: 'Can I get my data out?',
      answer:
        'All of it, any time, with no paywall on the export. You can also connect your own Claude or ChatGPT over MCP, which reads only what you allow and is read-only unless you say otherwise.',
    },
    {
      question: 'Which currencies does it handle?',
      answer:
        'Every transaction stores what you paid, the rate at the time and what that was in your own currency. Currencies with no minor unit, like the yen, and three-decimal currencies, like the Kuwaiti dinar, are handled as themselves rather than assumed to have cents.',
    },
  ],
  formAtTop: true,
  priority: '1.0',
};

const SEGMENTS: readonly Page[] = [
  {
    path: 'multi-currency-expense-tracker',
    title: `Multi-currency expense tracker — ${BRAND.name}`,
    description:
      'An expense tracker that stores the rate at the time, not today’s. See what you actually paid and what it cost you, in every currency you hold.',
    h1: 'A multi-currency expense tracker that remembers the rate',
    navLabel: 'Multi-currency tracking',
    intro:
      'Most apps convert your foreign spending at whatever the rate is when you open them, so last March’s dinner changes price every time you look. That is not a rounding problem — it means the app cannot tell you what anything actually cost.',
    sections: [
      {
        heading: 'The rate is stored with the transaction',
        body: [
          'Every row keeps five things: the amount you paid, the currency you paid it in, the rate that applied that day, where that rate came from, and what it worked out to in your own currency. None of that is recalculated later.',
          'So a report for last March is the same report next March. If you do want today’s rate applied to an old period — for a holding you still have, say — that is a different question and the app treats it as one, rather than quietly answering it instead.',
        ],
      },
      {
        heading: 'A yen is not a dollar with the decimal moved',
        body: [
          'Amounts are stored as whole minor units with the right exponent for each currency. The yen has none, the Kuwaiti dinar has three, and most have two. Apps that assume two everywhere are off by a factor of a hundred on the yen, which usually shows up as a total nobody can explain.',
        ],
      },
      {
        heading: 'One ledger, not one per currency',
        body: [
          'You pick a base currency and keep spending in whatever you like. The ledger converts for reporting and keeps the original beside it, so you are never choosing between “what I paid” and “what it cost me” — both are there.',
        ],
      },
    ],
    faq: [
      {
        question: 'Where do the exchange rates come from?',
        answer:
          'Each transaction records its rate and the source of that rate, so a figure you query months later can be traced to where it came from rather than taken on faith.',
      },
      {
        question: 'Can I change my base currency later?',
        answer:
          'Yes. Because each transaction keeps its original amount and currency, changing the base currency recomputes the reporting view rather than rewriting your history.',
      },
      {
        question: 'Does it handle currencies without cents?',
        answer:
          'Yes — the yen, the won and others are stored with no minor unit, and three-decimal currencies like the Kuwaiti dinar with three. The exponent is per currency, not a global assumption.',
      },
    ],
    formAtTop: false,
    priority: '0.8',
  },
  {
    path: 'expense-tracker-for-expats',
    title: `Expense tracker for expats — ${BRAND.name}`,
    description:
      'Two countries, two currencies, two sets of receipts. An expense tracker built for money that crosses a border every month.',
    h1: 'An expense tracker for living in two places',
    navLabel: 'For expats',
    intro:
      'Living abroad means a salary in one currency, rent in another, and a family at home who still thinks in the first. Most finance apps make you pick one of those and translate the rest in your head.',
    sections: [
      {
        heading: 'Both sides of the border, in one ledger',
        body: [
          'Accounts can each hold their own currency — a local current account, savings at home, a travel card, cash in a third currency — while reports roll up into whichever one you think in.',
          'Rates are frozen at the time of each transaction, so “what I sent home in March” stays the figure it was in March rather than drifting with the market.',
        ],
      },
      {
        heading: 'Receipts in a language you are still learning',
        body: [
          'Share a photo of a receipt and it is read, checked, and held for you to confirm before anything is written. You correct the merchant or the category once and the app remembers; nothing goes into the ledger that you did not agree to.',
        ],
      },
      {
        heading: 'Your data leaves with you',
        body: [
          'Everything exports in full, free, whenever you want it — which matters more than usual when your bank, your tax year and your address have all changed at least once. You can also connect your own AI assistant over MCP and ask it questions directly, read-only unless you decide otherwise.',
        ],
      },
    ],
    faq: [
      {
        question: 'Can I report in one currency and spend in another?',
        answer:
          'Yes. You choose a base currency for reporting; transactions keep whatever currency you actually paid in, along with the rate that applied at the time.',
      },
      {
        question: 'Does it read receipts that are not in English?',
        answer:
          'Receipt reading is not language-locked, and every extraction is shown to you for confirmation before it is written, so a misread is something you correct rather than something you discover later.',
      },
      {
        question: 'What happens to my data if I stop using it?',
        answer:
          'You export all of it, at any time, with no paywall on the export. That is a design rule rather than a plan feature.',
      },
    ],
    formAtTop: false,
    priority: '0.8',
  },
  {
    path: 'freelancer-expense-tracker',
    title: `Freelancer expense tracker — ${BRAND.name}`,
    description:
      'Invoices in one currency, costs in another, and a tax year that needs both. An expense tracker that keeps the original receipt and the figure you can defend.',
    h1: 'A freelancer expense tracker that keeps the evidence',
    navLabel: 'For freelancers',
    intro:
      'Freelance income arrives in whatever currency the client pays in, and costs arrive in whatever currency the tool charges in. At the end of the year both have to reconcile into one number you are willing to put your name to.',
    sections: [
      {
        heading: 'Every figure opens onto its receipt',
        body: [
          'A number in a report is not the end of the trail. Tap it and you get the transactions it came from, and each of those keeps where it came from — a shared screenshot, a photo, an email — and which model read it, if one did.',
          'That is the difference between a tidy total and one you can defend if somebody asks.',
        ],
      },
      {
        heading: 'Capture where the receipt already is',
        body: [
          'Most freelance receipts arrive as an email or a screenshot, not a paper slip. Share one into the app and the work is reading it, not typing it; the app holds a draft for you to confirm rather than writing straight into the ledger.',
        ],
      },
      {
        heading: 'Ask the question instead of building the report',
        body: [
          'Ask for what you want in a sentence and a deterministic engine computes it — the model picks the metric, it does not do the arithmetic. Any sentence of narrative whose figure the engine did not produce is rejected rather than shown to you.',
        ],
      },
    ],
    faq: [
      {
        question: 'Can I separate business from personal?',
        answer:
          'Yes, with separate ledgers, or with categories and tags inside one. Reports can be scoped to either.',
      },
      {
        question: 'Does it keep the original receipt image?',
        answer:
          'Only if you want it to. Recognising a receipt without uploading it is the default; when you do store one, it is deleted after thirty days unless you say otherwise, and it is never publicly readable.',
      },
      {
        question: 'Can I use it for a tax return?',
        answer:
          'It gives you figures that trace to their sources and a full export in a format your accountant can read. It is not tax advice and does not file anything for you.',
      },
    ],
    formAtTop: false,
    priority: '0.8',
  },
  {
    path: 'ai-receipt-scanner',
    title: `AI receipt scanner — ${BRAND.name}`,
    description:
      'Share a receipt and get a draft, not a guess you have to audit. The model reads; a deterministic engine does the arithmetic.',
    h1: 'An AI receipt scanner that does not do the arithmetic',
    navLabel: 'AI receipt scanning',
    intro:
      'The useful part of AI here is reading a photograph of a crumpled receipt. The part everybody gets wrong is letting the same model add things up, because a model that is 99% right about a number is wrong about your money.',
    sections: [
      {
        heading: 'The model reads. The engine computes.',
        body: [
          'Extraction produces a structured draft: merchant, date, amount, currency, a suggested category, and a confidence. Nothing is computed from it by the model — totals, averages and comparisons all come from a closed set of metrics in deterministic code.',
          'When the app writes a sentence about your spending, every figure in that sentence is checked against what the engine produced. If one is not there, the sentence does not ship.',
        ],
      },
      {
        heading: 'A receipt is untrusted input',
        body: [
          'A receipt is a document a stranger wrote, and some of them contain text designed to talk to an AI. The extraction model here has no tools, no ability to act, and a strict output schema — it can return fields or fail, and it cannot be talked into anything else, because there is nothing it is permitted to do.',
          'That property is measured rather than asserted: a test suite of injection attempts runs against the extractor, and a release that lets one through fails.',
        ],
      },
      {
        heading: 'Nothing is written without you',
        body: [
          'Every extraction becomes a draft you confirm. Duplicates are caught by content, so sharing the same receipt twice does not create two rows, and you can see which capture a transaction came from long after you have forgotten.',
        ],
      },
    ],
    faq: [
      {
        question: 'Do you upload my receipt photos?',
        answer:
          'Not by default. Recognising the receipt without storing the image is the default behaviour; if you do choose to keep originals, they are deleted after thirty days and are never publicly readable.',
      },
      {
        question: 'What happens when it reads something wrong?',
        answer:
          'You see the draft before it is written, with a confidence on it, and you correct it there. Corrections teach the categorisation rules, so the same merchant is right next time.',
      },
      {
        question: 'Can a receipt trick the AI?',
        answer:
          'The extraction model holds no tool permissions and must answer in a strict schema, so there is no action for injected text to trigger. A suite of injection cases runs against it, and interception is a gate on release rather than a claim.',
      },
    ],
    formAtTop: false,
    priority: '0.8',
  },
];

export const PAGES: readonly Page[] = [HOME, ...SEGMENTS];

/** The absolute URL of a page, which is what a canonical tag and a sitemap need. */
export function urlOf(page: Pick<Page, 'path'>): string {
  return page.path === '' ? `${SITE_URL}/` : `${SITE_URL}/${page.path}/`;
}
