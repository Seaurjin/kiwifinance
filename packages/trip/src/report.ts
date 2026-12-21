/**
 * A trip's spending, shaped for sharing.
 *
 * **This package computes nothing.** P-1 says the metric engine is the only
 * producer of numbers in the system, and a trip report that summed its own
 * rows would be a second producer — one that could drift from the first
 * without any test noticing, because both would look like arithmetic. So the
 * caller runs `expense_total`, `category_share` and `spend_by_currency` over
 * the trip's period, and this takes the Facts and shapes them.
 *
 * What it does own is **what leaves**. A trip report is the one thing in Kiwi
 * built to be posted publicly, and the default has to be the safe one,
 * because the share button is pressed in the moment and the regret is later.
 *
 * Four things are withheld unless the person turns them on, and each is a
 * real disclosure rather than tidiness:
 *
 * - **Merchant names.** A merchant is often a person: a clinic, a tutor, a
 *   host's name on a booking. "Top merchants" on a public card is a list of
 *   who somebody dealt with.
 * - **The dates.** This is the one people do not think of. "I spent this
 *   between 3 and 11 March" posted publicly is a notice that a home was
 *   empty on those days. The card says "9 days" instead.
 * - **The trip's name.** The person typed it for themselves, and people type
 *   things like "honeymoon with Sarah" and "Mum's treatment, Osaka".
 * - **The category breakdown.** Less obviously sensitive than the rest and
 *   still capable of saying "a fifth of this trip was medical".
 *
 * The total and the day count are the point of the thing, so those are on by
 * default. Nothing else is.
 */

import { dayCount, type Period } from '@kiwi/core';
import type { Fact, ScalarFact, SeriesFact } from '@kiwi/metrics';

/** The metrics a trip report is built from, in the order it wants them. */
export const TRIP_METRICS = ['expense_total', 'category_share', 'spend_by_currency'] as const;

/** What a shared card is allowed to say. Every flag defaults to off. */
export interface ShareOptions {
  /** Name the merchants. A merchant is frequently a person. */
  readonly merchants?: boolean;
  /**
   * Print the actual dates instead of a day count.
   *
   * Off by default because a public "3–11 March" is a statement that a home
   * was empty on those days, which is not a thing a finance app should help
   * anybody publish by accident.
   */
  readonly dates?: boolean;
  /** Use the name the person typed, rather than a neutral one. */
  readonly title?: boolean;
  /** Break the total down by category. */
  readonly categories?: boolean;
}

/** Everything off: what the share button does when nobody has chosen. */
export const SAFE_SHARE: Required<ShareOptions> = Object.freeze({
  merchants: false,
  dates: false,
  title: false,
  categories: false,
});

/** Everything on: for the person's own screen, never for a link. */
export const FULL_DETAIL: Required<ShareOptions> = Object.freeze({
  merchants: true,
  dates: true,
  title: true,
  categories: true,
});

export function shareOptions(given: ShareOptions = {}): Required<ShareOptions> {
  return {
    merchants: given.merchants ?? SAFE_SHARE.merchants,
    dates: given.dates ?? SAFE_SHARE.dates,
    title: given.title ?? SAFE_SHARE.title,
    categories: given.categories ?? SAFE_SHARE.categories,
  };
}

/**
 * Fields a share option can reveal, named so a test can assert the default.
 *
 * A list rather than a sentence in a comment: adding a field to the card has
 * to be a deliberate edit to a file that says each one is off until asked
 * for, instead of a new property that quietly ships enabled.
 */
export const WITHHELD_BY_DEFAULT = ['merchants', 'dates', 'title', 'categories'] as const;

export interface Trip {
  /** What the person called it. Never leaves unless `title` is on. */
  readonly name: string;
  readonly period: Period;
}

export interface TripLine {
  readonly label: string;
  /** Minor units of the report's currency. */
  readonly amountMinor: number;
  /** Share of the total, 0–1. */
  readonly share: number;
}

export interface TripReport {
  /** The trip's name, or a neutral one when the name is withheld. */
  readonly title: string;
  /** Inclusive day count. A one-day trip is 1. */
  readonly days: number;
  /** Present only when dates are allowed out. */
  readonly period?: Period;
  /** Null when the metric could not be computed — never a zero standing in. */
  readonly totalMinor: number | null;
  readonly currency: string | null;
  /** Rounded down: a per-day figure that rounds up overstates the trip. */
  readonly perDayMinor: number | null;
  readonly currencies: readonly TripLine[];
  readonly categories: readonly TripLine[];
  readonly merchants: readonly TripLine[];
  /** Which options produced this, so a reader knows what is missing. */
  readonly shared: Required<ShareOptions>;
}

function scalarOf(facts: readonly Fact[], metric: string): ScalarFact | null {
  const found = facts.find((fact) => fact.kind === 'scalar' && fact.metric === metric);
  return found === undefined ? null : (found as ScalarFact);
}

function seriesOf(facts: readonly Fact[], metric: string): SeriesFact | null {
  const found = facts.find((fact) => fact.kind === 'series' && fact.metric === metric);
  return found === undefined ? null : (found as SeriesFact);
}

function linesOf(fact: SeriesFact | null, total: number | null, limit: number): TripLine[] {
  if (fact === null) return [];
  return fact.rows
    .filter((row): row is typeof row & { value: number } => row.value !== null)
    .map((row) => ({
      label: row.label,
      amountMinor: row.value,
      share: row.share ?? (total === null || total === 0 ? 0 : row.value / total),
    }))
    .sort((a, b) => b.amountMinor - a.amountMinor)
    .slice(0, limit);
}

/**
 * The card, from facts the metric engine produced.
 *
 * A withheld field is **absent or empty**, not blanked-out text: a card that
 * says "merchants: hidden" tells a reader there were merchants worth hiding,
 * which is a smaller version of the thing being avoided.
 */
export function tripReport(input: {
  trip: Trip;
  facts: readonly Fact[];
  options?: ShareOptions;
}): TripReport {
  const shared = shareOptions(input.options);
  const days = dayCount(input.trip.period);

  const total = scalarOf(input.facts, 'expense_total');
  const totalMinor = total?.value ?? null;
  const currency = total?.currency ?? null;

  return {
    title: shared.title ? input.trip.name : neutralTitle(days),
    days,
    ...(shared.dates ? { period: input.trip.period } : {}),
    totalMinor,
    currency,
    // Floor, not round: a per-day figure that rounds up lets the arithmetic
    // on the card disagree with the total printed beside it.
    perDayMinor: totalMinor === null || days === 0 ? null : Math.floor(totalMinor / days),
    currencies: linesOf(seriesOf(input.facts, 'spend_by_currency'), totalMinor, 8),
    categories: shared.categories
      ? linesOf(seriesOf(input.facts, 'category_share'), totalMinor, 6)
      : [],
    merchants: shared.merchants ? linesOf(seriesOf(input.facts, 'top_merchants'), totalMinor, 5) : [],
    shared,
  };
}

/**
 * A title that says nothing.
 *
 * The day count rather than "A trip", because the day count is already on the
 * card and a reader who sees "A trip" wonders what the real name was.
 */
function neutralTitle(days: number): string {
  return days === 1 ? 'A day away' : `${days} days away`;
}

/**
 * Why a report would be unsafe to publish as it stands.
 *
 * Returned as a list of plain sentences rather than a boolean, because the
 * person is about to make a judgement and "unsafe" is not a judgement — "this
 * names 5 merchants" and "this says you were away from 3 to 11 March" are.
 * Empty means nothing beyond the total and the day count is in it.
 */
export function whatThisReveals(report: TripReport): string[] {
  const reveals: string[] = [];
  if (report.shared.title) reveals.push(`It is titled "${report.title}".`);
  if (report.shared.dates && report.period !== undefined) {
    reveals.push(
      `It says you were away from ${report.period.from} to ${report.period.to}, which also says your home was empty then.`,
    );
  }
  if (report.shared.merchants && report.merchants.length > 0) {
    reveals.push(`It names ${report.merchants.length} places you spent money.`);
  }
  if (report.shared.categories && report.categories.length > 0) {
    reveals.push(`It breaks the total into ${report.categories.length} categories.`);
  }
  return reveals;
}
