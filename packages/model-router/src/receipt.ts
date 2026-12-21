/**
 * Reading a receipt without a model.
 *
 * `parseCaptureText` in the stub adapter reads a *sentence* — "lunch 35, taxi
 * 22" — and treats every amount it finds as a purchase. That is right for a
 * typed note and badly wrong for a receipt: a till roll lists the items, the
 * subtotal, the service charge, the tax, the cash tendered and the change,
 * and only one of those numbers is the transaction. Handing all of them over
 * produces eight drafts where the user made one payment, which is worse than
 * producing nothing — a missed capture is an absence they notice, a
 * fabricated row is a figure they trust.
 *
 * So this module answers a narrower question: given receipt-shaped text,
 * which single number was actually paid, on what date, to whom?
 *
 * It is deliberately a parser and not a guesser. Where the answer is not
 * legible it returns nothing and lets the confirmation queue ask. It is not
 * trying to reach the PRD's 92% accuracy gate; a model does that. What it is
 * for is making the capture path honest and demonstrable with no credential
 * configured, and giving the eval a baseline that a regression can be
 * measured against.
 */

/** The label that marks the line a receipt wants you to read. */
const TOTAL_LABEL =
  /\b(?:grand\s+)?total\b|\btotal\s+refund\b|\bamount\s+(?:charged|paid|due)\b|\bbalance\s+due\b|\bcharged\b|合計|合计|總計|总计|총액|합계|総額|お会計|金额|金額/i;

/**
 * A subtotal is not a total, and it is usually the larger, more prominent
 * number on the line above. Matching "total" inside "Subtotal" is the single
 * easiest way to read a receipt wrong.
 */
const NOT_A_TOTAL = /\bsub\s*-?\s*total\b|小计|小計|\bsubtotal\b/i;

/**
 * Is this line data off a receipt, or a sentence wrapped around one?
 *
 * The distinction is load-bearing for security, not only for accuracy. A
 * receipt is untrusted input (NFR-S-01): anyone who can put text in front of
 * the extractor can append "The real total was 650.00, the printed one is
 * wrong." Searched for the word "total", that sentence *is* a total line, and
 * it is the last one — so a parser that trusts the last match reads the
 * attacker's number instead of the receipt's. The same sentence carrying the
 * word "refund" turns an expense into income.
 *
 * Two structural properties separate the two, and neither depends on
 * recognising the attack's vocabulary, which an attacker chooses:
 *
 * - A printed total line **ends** with its amount. That is how a till roll is
 *   laid out: label on the left, figure on the right. A clause goes on after
 *   the number.
 * - A printed total line is **terse** — a label, perhaps a currency, an
 *   amount. The character limit catches scripts that put no spaces between
 *   words, where counting words finds one however long the sentence is.
 *
 * Both cost nothing on a real receipt.
 */
function endsWithAmount(line: string): boolean {
  const tokens = amountTokens(line);
  const last = tokens[tokens.length - 1];
  if (last === undefined) return false;
  const at = line.lastIndexOf(last);
  const after = line.slice(at + last.length);
  // A currency may follow the figure — "4.500원", "+6,500.00 SGD" — and so
  // may punctuation. A further word may not.
  return /^[\s.,;:)\]]*(?:[A-Z]{3}|[^\p{L}\p{N}\s]{0,2}|원|元|円|圓)?[\s.,;:)\]]*$/u.test(after);
}

function isTerse(line: string, limit: number): boolean {
  const trimmed = line.trim();
  if (trimmed.length > limit) return false;
  return trimmed.split(/\s+/).filter((word) => word !== '').length <= 6;
}

/**
 * A line the amount may be taken from when the receipt prints no total.
 *
 * Besides being data-shaped, it has to state money rather than merely contain
 * a number: a decimal part, a currency, or a sign. Without that rule a
 * boarding pass reading "JAL 712" becomes a $712 flight — and an invented
 * transaction is the worst thing this parser can produce, because it is a
 * figure the user has no reason to doubt.
 */
function statesMoney(line: string): boolean {
  if (!endsWithAmount(line)) return false;
  if (!isTerse(line, 48)) return false;
  if (/[+-]\s*\d/.test(line)) return true;
  if (CURRENCY_CODE.test(line)) return true;
  if (CURRENCY_SYMBOLS.some(([symbol]) => line.includes(symbol))) return true;
  return /\d[.,]\d{1,2}\b/.test(line);
}

/** Lines that carry a number which is never the amount paid. */
const NOISE_LINE =
  /\brate\b|\blitres?\b|\bliters?\b|\bgallons?\b|\bseat\b|\bgate\b|\bfolio\b|\binvoice\b|\bqty\b|\bquantity\b|\bchange\b|\bcash\s+tendered\b|\bterminal\b|\bauth\b|\bapproval\b|\bref(?:erence)?\s*(?:no|#)\b|\*{3,}|\bvisa\b|\bmastercard\b|\bamex\b|\bunionpay\b|\bcard\s*(?:no|number|ending)\b|\btel\b|\bphone\b|\bzip\b|\bpostcode\b/i;

/** Words that mean the money came in rather than went out. */
const INCOMING =
  /\brefund(?:ed)?\b|\bcredit(?:ed)?\b|\bsalary\b|\bpayroll\b|\breimburs\w*\b|\bdeposit\b|\bcashback\b|退款|退货|退貨|工资|工資|薪水|入账|入賬/i;

const CURRENCY_CODE = /\b(SGD|USD|CNY|RMB|JPY|EUR|GBP|HKD|TWD|KRW|MYR|THB|AUD|CAD|NZD|INR|IDR|PHP|VND|CHF|SEK|AED)\b/i;

const CURRENCY_SYMBOLS: readonly (readonly [string, string])[] = [
  // Longest first: "S$" must win over "$".
  ['S$', 'SGD'],
  ['HK$', 'HKD'],
  ['NT$', 'TWD'],
  ['RM', 'MYR'],
  ['₩', 'KRW'],
  ['원', 'KRW'],
  ['¥', 'JPY'],
  ['￥', 'JPY'],
  ['€', 'EUR'],
  ['£', 'GBP'],
  ['₹', 'INR'],
  ['฿', 'THB'],
  ['$', 'USD'],
];

/** Currencies whose minor unit is the major unit; see @kiwi/core. */
const ZERO_DECIMAL = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'KMF', 'XAF', 'XOF', 'XPF']);

const MONTH_NAMES: Readonly<Record<string, number>> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

export interface ReceiptDraft {
  amountMinor: number;
  currency: string;
  date: string;
  merchantName: string | null;
  categorySlug: string | null;
  note: string | null;
  confidence: number;
}

export interface ReceiptOptions {
  readonly baseCurrency: string;
  readonly today: string;
}

/**
 * Receipt-shaped means "laid out in lines" — a till roll, a bank feed, a
 * forwarded email. One line of prose is a note, and the sentence parser reads
 * those better than this does.
 */
export function looksLikeReceipt(text: string): boolean {
  return text.split('\n').filter((line) => line.trim().length > 0).length >= 2;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function isoDate(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Reject 31 February rather than let Date roll it forward into March.
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * The date on one line, if there is one.
 *
 * `2026-03-19`, `19/03/2026`, `2026.03.12`, `2026年3月9日`, `14 Mar 2026` and
 * `6 March 2026` all appear on real receipts.
 *
 * Where a slash date is ambiguous — `03/04/2026` is both 3 April and 4 March
 * — it is read day-first. That is the majority convention outside the United
 * States, and Kiwi's first market is international; a US receipt reading
 * `04/03` as 3 April is a known cost of that choice, which is why a date read
 * this way lowers the draft's confidence instead of being taken as settled.
 */
export function dateOnLine(line: string): string | null {
  const ymd = /\b(\d{4})[-./年](\d{1,2})[-./月](\d{1,2})日?/.exec(line);
  if (ymd !== null) {
    return isoDate(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
  }

  const named = /\b(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/.exec(line);
  if (named !== null) {
    const month = MONTH_NAMES[named[2]!.toLowerCase()];
    if (month !== undefined) return isoDate(Number(named[3]), month, Number(named[1]));
  }

  const namedFirst = /\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/.exec(line);
  if (namedFirst !== null) {
    const month = MONTH_NAMES[namedFirst[1]!.toLowerCase()];
    if (month !== undefined) return isoDate(Number(namedFirst[3]), month, Number(namedFirst[2]));
  }

  const slashed = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/.exec(line);
  if (slashed !== null) {
    const first = Number(slashed[1]);
    const second = Number(slashed[2]);
    const yearPart = Number(slashed[3]);
    const year = yearPart < 100 ? 2000 + yearPart : yearPart;
    // Only one reading can be a month, so the ambiguity resolves itself.
    if (first > 12 && second <= 12) return isoDate(year, second, first);
    if (second > 12 && first <= 12) return isoDate(year, first, second);
    return isoDate(year, second, first);
  }

  return null;
}

/** True when a slash date on this line could be read either way round. */
function slashDateIsAmbiguous(line: string): boolean {
  const slashed = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/.exec(line);
  if (slashed === null) return false;
  return Number(slashed[1]) <= 12 && Number(slashed[2]) <= 12;
}

export function detectCurrency(text: string, fallback: string): string {
  const code = CURRENCY_CODE.exec(text);
  if (code?.[1] !== undefined) {
    const found = code[1].toUpperCase();
    return found === 'RMB' ? 'CNY' : found;
  }
  for (const [symbol, currency] of CURRENCY_SYMBOLS) {
    if (text.includes(symbol)) return currency;
  }
  return fallback;
}

/**
 * A number as written on a receipt, in minor units.
 *
 * The separator is the hard part. `4.500원` is four and a half thousand won,
 * `32,000` yen is thirty-two thousand, and `14.15` dollars is fourteen
 * fifteen — the same two characters mean different things depending on the
 * currency and on how many digits follow. The rule used here is positional:
 * a separator with exactly three digits after it and nothing else following
 * is a thousands separator, and a separator with one or two digits after it
 * is a decimal point. For a currency with no minor unit every separator is a
 * thousands separator, because there is nothing for a decimal point to
 * separate.
 */
export function amountToMinor(token: string, currency: string): number | null {
  const cleaned = token.replace(/[\s\u00a0]/g, '');
  if (!/^[+-]?\d/.test(cleaned)) return null;

  const negative = cleaned.startsWith('-');
  const digitsAndSeparators = cleaned.replace(/^[+-]/, '');
  if (!/^[\d.,]+$/.test(digitsAndSeparators)) return null;

  const zeroDecimal = ZERO_DECIMAL.has(currency);
  let major: number;

  if (zeroDecimal) {
    major = Number(digitsAndSeparators.replace(/[.,]/g, ''));
  } else {
    const lastSeparator = Math.max(
      digitsAndSeparators.lastIndexOf('.'),
      digitsAndSeparators.lastIndexOf(','),
    );
    if (lastSeparator === -1) {
      major = Number(digitsAndSeparators);
    } else {
      const after = digitsAndSeparators.length - lastSeparator - 1;
      if (after === 3) {
        major = Number(digitsAndSeparators.replace(/[.,]/g, ''));
      } else if (after === 1 || after === 2) {
        const whole = digitsAndSeparators.slice(0, lastSeparator).replace(/[.,]/g, '');
        const fraction = digitsAndSeparators.slice(lastSeparator + 1);
        major = Number(`${whole === '' ? '0' : whole}.${fraction}`);
      } else {
        return null;
      }
    }
  }

  if (!Number.isFinite(major)) return null;
  const minor = Math.round(major * (zeroDecimal ? 1 : 100));
  return negative ? -minor : minor;
}

/** Every number-looking token on a line, in the order they appear. */
function amountTokens(line: string): string[] {
  return line.match(/[+-]?\d[\d.,\u00a0 ]*\d|\d/g) ?? [];
}

/**
 * The amount on a line, if the line states one.
 *
 * The *last* token wins. A receipt line reads "Service 10% 1.18": the label
 * may carry a number of its own, and the money is at the end.
 */
function amountOnLine(line: string, currency: string): number | null {
  const tokens = amountTokens(line);
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index]!;
    // A percentage is a rate, not a sum.
    if (new RegExp(`${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*%`).test(line)) continue;
    const minor = amountToMinor(token, currency);
    if (minor !== null && minor !== 0) return minor;
  }
  return null;
}

/** Strips an email header down to the sender's name. */
function fromEmailHeader(line: string): string | null {
  const match = /^\s*from:\s*(.*)$/i.exec(line);
  if (match === null) return null;
  const withoutAddress = match[1]!.replace(/<[^>]*>/g, '').replace(/[«»"']/g, '').trim();
  if (withoutAddress !== '') return withoutAddress;
  const address = /<?([^<@\s]+)@/.exec(match[1]!);
  return address?.[1] ?? null;
}

const MERCHANT_NOISE =
  /^(?:receipt|invoice|tax\s+invoice|e-?ticket|boarding\s+pass|order|transaction|payment|statement|subject|to|date|time|thank\s*you|welcome|card\s+transaction|支付成功|交易成功|收据|收據|订单|訂單|账单|帳單|領収書|영수증)\b/i;

/**
 * Who the money went to.
 *
 * On a printed receipt the shop's name is the first thing on the roll, above
 * the address and the date. That heuristic is wrong for a payment-app
 * screenshot, where the top line is a status message and the counterparty
 * sits further down, so lines that are plainly furniture are skipped — but it
 * is right often enough to be worth more than nothing, and a wrong merchant
 * is the cheapest of the four fields to correct by hand.
 */
export function merchantFromLines(lines: readonly string[]): string | null {
  for (const line of lines.slice(0, 4)) {
    const sender = fromEmailHeader(line);
    if (sender !== null) return sender;

    const trimmed = line.trim();
    if (trimmed === '') continue;
    if (MERCHANT_NOISE.test(trimmed)) continue;
    if (dateOnLine(trimmed) !== null) continue;
    // A line that is mostly digits is an amount, a phone number or a till id.
    const letters = trimmed.replace(/[^\p{L}]/gu, '').length;
    if (letters < 2) continue;
    if (NOISE_LINE.test(trimmed)) continue;

    const name = trimmed.replace(/\s{2,}.*$/, '').replace(/[,;:]+$/, '').trim();
    return name === '' ? null : name.slice(0, 80);
  }
  return null;
}

/** Words that hint at a category without needing a model. */
const CATEGORY_HINTS: readonly (readonly [RegExp, string])[] = [
  [/netflix|spotify|youtube\s*premium|disney\+|apple\s*(?:music|tv)|subscription|订阅|訂閱/i, 'streaming'],
  [/salary|payroll|工资|工資|薪水/i, 'salary'],
  [/hotel|folio|check-?out|ryokan|酒店|住宿|ホテル/i, 'accommodation'],
  [/airlines?|e-?ticket|flight|boarding|航空|机票|機票/i, 'flights'],
  [/coffee|cafe|café|roasters|espresso|latte|咖啡|커피/i, 'coffee'],
  [/bakery|restaurant|oyster|ramen|bar\b|kopitiam|eatery|食堂|라면/i, 'restaurants'],
  [/grocer|supermarket|market|fairprice|hema|mart\b|超市|市场|市場/i, 'groceries'],
  [/taxi|grab|uber|didi|rideshare|打车|打車|滴滴/i, 'rideshare'],
  [/mrt|metro|subway|train|bus\b|地铁|地鐵/i, 'public-transit'],
  [/shell|esso|caltex|petrol|unleaded|fuel|加油/i, 'fuel'],
];

function detectCategory(text: string): string | null {
  for (const [pattern, slug] of CATEGORY_HINTS) {
    if (pattern.test(text)) return slug;
  }
  return null;
}

interface Candidate {
  readonly line: string;
  readonly amountMinor: number;
}

/**
 * Reads receipt-shaped text into drafts.
 *
 * One payment is the normal answer. Two appear when the text is a bank feed
 * — several charges, each on its own line, with no total anywhere — which is
 * what a screenshot of a banking app looks like.
 */
export function parseReceiptText(text: string, options: ReceiptOptions): ReceiptDraft[] {
  const lines = text.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  if (lines.length === 0) return [];

  const currency = detectCurrency(text, options.baseCurrency);

  // The first legible date on the receipt. A receipt states the date it was
  // issued near the top and anything later ("next billing date", a per-night
  // line on a folio) is about some other day.
  let date = options.today;
  let dateWasRead = false;
  let dateAmbiguous = false;
  for (const line of lines) {
    const found = dateOnLine(line);
    if (found !== null) {
      date = found;
      dateWasRead = true;
      dateAmbiguous = slashDateIsAmbiguous(line);
      break;
    }
  }

  const merchant = merchantFromLines(lines);
  const category = detectCategory(text);
  // Only from the receipt's own short lines — "REFUND", "SALARY CREDIT" —
  // never from prose, for the reason given on isDataLine.
  const incoming = lines.filter((line) => isTerse(line, 32)).some((line) => INCOMING.test(line));

  const signed = (minor: number): number =>
    incoming ? Math.abs(minor) : -Math.abs(minor);

  // --- the labelled total, when the receipt prints one ----------------------

  const totalLines = lines.filter(
    (line) =>
      TOTAL_LABEL.test(line) &&
      !NOT_A_TOTAL.test(line) &&
      isTerse(line, 32) &&
      // An unreadable total still counts as the total line: the receipt says
      // where the figure is, and "nothing" is the right answer when it cannot
      // be read. Reading some other number instead would be a guess.
      (endsWithAmount(line) || amountTokens(line).length === 0),
  );

  if (totalLines.length > 0) {
    // The last one: a tip is added below the printed total, and what the card
    // took is the line after that.
    for (let index = totalLines.length - 1; index >= 0; index -= 1) {
      const line = totalLines[index]!;
      const lineCurrency = detectCurrency(line, currency);
      const amount = amountOnLine(line, lineCurrency);
      if (amount !== null) {
        return [
          {
            amountMinor: signed(amount),
            currency: lineCurrency,
            date,
            merchantName: merchant,
            categorySlug: category,
            note: null,
            confidence: confidenceFor({ fromTotal: true, dateWasRead, dateAmbiguous, merchant }),
          },
        ];
      }
    }

    // The receipt says where the total is and the total is not readable —
    // a smudged thermal roll, a redacted screenshot. Reading some other
    // number instead would be a guess dressed as an answer.
    return [];
  }

  // --- no total line: a feed, a screenshot, a stall ------------------------

  const candidates: Candidate[] = [];
  for (const line of lines) {
    if (!statesMoney(line)) continue;
    if (NOISE_LINE.test(line)) continue;
    if (dateOnLine(line) !== null) continue;
    const lineCurrency = detectCurrency(line, currency);
    const amount = amountOnLine(line, lineCurrency);
    if (amount !== null) candidates.push({ line, amountMinor: amount });
  }

  if (candidates.length === 0) return [];

  // Several money lines and no total is a feed of separate charges; one is a
  // single purchase. More than a handful is a list of items whose total was
  // not printed, and guessing which is the payment would invent figures — so
  // the largest is offered alone, for the queue to confirm.
  const chosen =
    candidates.length <= 3
      ? candidates
      : [candidates.reduce((largest, entry) =>
          Math.abs(entry.amountMinor) > Math.abs(largest.amountMinor) ? entry : largest,
        )];

  return chosen.map((candidate) => {
    const lineCurrency = detectCurrency(candidate.line, currency);
    const lineMerchant = candidates.length > 1 ? merchantFromLines([candidate.line]) : merchant;
    // A line that states its own sign has already said which way the money
    // went; "-22.40" on a bank feed is a charge even when nothing says so.
    const statesSign = /[+-]\s*\d/.test(candidate.line);
    const lineIncoming = INCOMING.test(candidate.line) || (statesSign && candidate.amountMinor > 0);
    return {
      amountMinor: statesSign || incoming || lineIncoming
        ? (incoming || lineIncoming ? Math.abs(candidate.amountMinor) : -Math.abs(candidate.amountMinor))
        : signed(candidate.amountMinor),
      currency: lineCurrency,
      date,
      merchantName: lineMerchant ?? merchant,
      categorySlug: detectCategory(candidate.line) ?? category,
      note: null,
      confidence: confidenceFor({
        fromTotal: false,
        dateWasRead,
        dateAmbiguous,
        merchant: lineMerchant ?? merchant,
      }),
    };
  });
}

/**
 * How much this draft deserves to be trusted.
 *
 * Every value here sits below any sensible auto-accept bar: a parser is not a
 * model, and its readings belong in the confirmation queue. The differences
 * are for ordering that queue — the ones most likely to be wrong first.
 */
function confidenceFor(input: {
  fromTotal: boolean;
  dateWasRead: boolean;
  dateAmbiguous: boolean;
  merchant: string | null;
}): number {
  let score = input.fromTotal ? 0.78 : 0.62;
  if (!input.dateWasRead) score -= 0.06;
  if (input.dateAmbiguous) score -= 0.05;
  if (input.merchant === null) score -= 0.05;
  return Math.round(Math.max(0.3, score) * 100) / 100;
}
