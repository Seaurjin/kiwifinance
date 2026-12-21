/**
 * The card, as an image and as text.
 *
 * SVG rather than a PNG because there is no renderer on the server and
 * putting one there to draw six lines of text would be a browser in the
 * dependency tree. An SVG posts into a message, renders in both apps, prints,
 * and — the part that matters — can be read before it is sent, which a
 * rasterised image cannot.
 *
 * **Everything is inline.** No font files, no stylesheet, no external
 * reference of any kind. A card that fetches a font tells whoever hosts that
 * font every time somebody opens the image, which turns a shared picture into
 * a tracker for a thing the person was trying to share, not broadcast.
 *
 * **Every string is escaped, including ones that came from our own
 * database.** A merchant name is typed by a user and read out of a receipt by
 * a model; `<` in a merchant name would otherwise end the text element and
 * everything after it would be markup.
 */

import { formatMoney, minorUnitsPerMajor, type CurrencyCode } from '@kiwi/core';
import type { TripLine, TripReport } from './report.ts';

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * An amount with thousands separators, for a card a person reads.
 *
 * `formatMoney` is deliberately locale-independent and unseparated, because
 * it is used for hashes and snapshots where a comma would be a bug. A card is
 * the other case: `12,480.00 JPY` is read correctly at a glance and
 * `1248000 JPY` is not.
 */
export function readableMoney(amountMinor: number, currency: string): string {
  const plain = formatMoney({ amountMinor, currency: currency as CurrencyCode });
  const [figure = '', code = ''] = plain.split(' ');
  const negative = figure.startsWith('-');
  const unsigned = negative ? figure.slice(1) : figure;
  const [whole = '', fraction] = unsigned.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const joined = fraction === undefined ? grouped : `${grouped}.${fraction}`;
  return `${negative ? '-' : ''}${joined} ${code}`;
}

/** 42.3% — one decimal, because 0% and 100% on a share are both suspicious. */
function percent(share: number): string {
  return `${(share * 100).toFixed(1)}%`;
}

/**
 * What a screen reader says instead of the card.
 *
 * The heading and the total, which is the whole of the information, without
 * repeating a day count the heading already carries — a label reading "9 days
 * away, 9 days" is the same duplication as on the card, except that the
 * person hearing it cannot see that it was a mistake.
 */
function ariaLabel(report: TripReport): string {
  const subtitle = subtitleFor(report);
  const head = subtitle === null ? report.title : `${report.title}, ${subtitle}`;
  if (report.totalMinor === null || report.currency === null) {
    return `${head}. No spending recorded.`;
  }
  return `${head}. Total ${readableMoney(report.totalMinor, report.currency)}.`;
}

/** "9 days", or the dates too, or nothing when the heading already said it. */
function subtitleFor(report: TripReport): string | null {
  const length = `${report.days} ${report.days === 1 ? 'day' : 'days'}`;
  if (report.period !== undefined) {
    return `${report.period.from} to ${report.period.to}  ·  ${length}`;
  }
  return report.shared.title ? length : null;
}

const WIDTH = 600;
const PADDING = 36;

/**
 * Theme tokens, light and dark.
 *
 * Both are emitted, and a `prefers-color-scheme` block inside the SVG picks
 * one. A card is posted into messaging apps that are mostly dark and web
 * pages that are mostly light, and a single palette is wrong in one of them.
 */
const STYLE = `
  .bg { fill: #ffffff; }
  .rule { stroke: #e4e4e7; }
  .ink { fill: #18181b; }
  .ink2 { fill: #71717a; }
  @media (prefers-color-scheme: dark) {
    .bg { fill: #18181b; }
    .rule { stroke: #3f3f46; }
    .ink { fill: #fafafa; }
    .ink2 { fill: #a1a1aa; }
  }
`.trim();

const FONT =
  'font-family="ui-sans-serif, -apple-system, BlinkMacSystemFont, Segoe UI, Helvetica, Arial, sans-serif"';

interface Cursor {
  y: number;
  readonly parts: string[];
}

function text(
  cursor: Cursor,
  content: string,
  options: { size: number; className: string; x?: number; anchor?: 'start' | 'end'; weight?: number },
): void {
  const x = options.x ?? PADDING;
  const anchor = options.anchor === 'end' ? ' text-anchor="end"' : '';
  const weight = options.weight === undefined ? '' : ` font-weight="${options.weight}"`;
  cursor.parts.push(
    `<text x="${x}" y="${cursor.y}" class="${options.className}" font-size="${options.size}"${weight}${anchor}>${escapeXml(content)}</text>`,
  );
}

function lineRows(cursor: Cursor, lines: readonly TripLine[], currency: string): void {
  for (const line of lines) {
    cursor.y += 26;
    text(cursor, line.label, { size: 14, className: 'ink' });
    text(cursor, `${readableMoney(line.amountMinor, currency)}  ·  ${percent(line.share)}`, {
      size: 14,
      className: 'ink2',
      x: WIDTH - PADDING,
      anchor: 'end',
    });
  }
}

/**
 * The card.
 *
 * Deterministic: the same report produces byte-identical SVG, which is what
 * lets a test assert that a withheld field is absent rather than merely
 * unlikely to appear.
 */
export function tripSvg(report: TripReport, options: { brand?: string } = {}): string {
  const cursor: Cursor = { y: PADDING + 22, parts: [] };

  text(cursor, report.title, { size: 24, className: 'ink', weight: 600 });

  // The dates when they are allowed out, the day count when they are not, and
  // nothing at all when the heading already carried it — a withheld title is
  // rendered as "9 days away", and a "9 days" directly under it reads as a
  // layout mistake rather than as information.
  //
  // Never a blanked-out placeholder where the dates were: a card that says the
  // dates are hidden says there were dates worth hiding.
  const subtitle = subtitleFor(report);
  if (subtitle !== null) {
    cursor.y += 22;
    text(cursor, subtitle, { size: 14, className: 'ink2' });
  }

  cursor.y += 48;
  if (report.totalMinor === null || report.currency === null) {
    // Never a zero standing in for an absent figure: a trip card reading
    // "0.00" is a statement that nothing was spent.
    text(cursor, 'No spending recorded', { size: 32, className: 'ink', weight: 600 });
  } else {
    text(cursor, readableMoney(report.totalMinor, report.currency), {
      size: 32,
      className: 'ink',
      weight: 600,
    });
    if (report.perDayMinor !== null) {
      cursor.y += 22;
      text(cursor, `${readableMoney(report.perDayMinor, report.currency)} a day`, {
        size: 14,
        className: 'ink2',
      });
    }
  }

  const currency = report.currency ?? 'USD';

  const sections: { heading: string; lines: readonly TripLine[] }[] = [
    { heading: 'Currencies', lines: report.currencies },
    { heading: 'Categories', lines: report.categories },
    { heading: 'Places', lines: report.merchants },
  ].filter((section) => section.lines.length > 0);

  for (const section of sections) {
    cursor.y += 34;
    cursor.parts.push(
      `<line x1="${PADDING}" y1="${cursor.y - 14}" x2="${WIDTH - PADDING}" y2="${cursor.y - 14}" class="rule" stroke-width="1" />`,
    );
    text(cursor, section.heading.toUpperCase(), { size: 11, className: 'ink2', weight: 600 });
    lineRows(cursor, section.lines, currency);
  }

  cursor.y += 40;
  text(cursor, options.brand ?? '', { size: 11, className: 'ink2' });

  const height = cursor.y + PADDING - 12;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-label="${escapeXml(ariaLabel(report))}" ${FONT}>`,
    `<style>${STYLE}</style>`,
    `<rect width="${WIDTH}" height="${height}" rx="18" class="bg" />`,
    `<rect x="0.5" y="0.5" width="${WIDTH - 1}" height="${height - 1}" rx="17.5" fill="none" class="rule" stroke-width="1" />`,
    ...cursor.parts,
    '</svg>',
  ].join('\n');
}

/** The same card as plain text, for a message body or a terminal. */
export function tripText(report: TripReport): string {
  const lines: string[] = [report.title];

  const subtitle = subtitleFor(report);
  if (subtitle !== null) lines.push(subtitle);

  lines.push('');
  if (report.totalMinor === null || report.currency === null) {
    lines.push('No spending recorded');
  } else {
    lines.push(readableMoney(report.totalMinor, report.currency));
    if (report.perDayMinor !== null) {
      lines.push(`${readableMoney(report.perDayMinor, report.currency)} a day`);
    }
  }

  const currency = report.currency ?? 'USD';
  for (const section of [
    { heading: 'Currencies', rows: report.currencies },
    { heading: 'Categories', rows: report.categories },
    { heading: 'Places', rows: report.merchants },
  ]) {
    if (section.rows.length === 0) continue;
    lines.push('', section.heading);
    for (const row of section.rows) {
      lines.push(
        `  ${row.label.padEnd(20)} ${readableMoney(row.amountMinor, currency).padStart(14)}  ${percent(row.share)}`,
      );
    }
  }

  return lines.join('\n');
}

/** Exported so a test can prove a zero-exponent currency is not divided. */
export const minorUnits = minorUnitsPerMajor;
