/**
 * How many people got how far, and nothing about who.
 *
 * The question this answers is the only analytics question that matters
 * before launch: of the people who arrive, how many record a transaction, how
 * many start a trial, and how many pay. Everything else is detail that can be
 * added once there is a number to add detail to.
 *
 * **No third party, and no account to sign up for.** PostHog is already
 * wired in and already strips amounts, merchants and addresses — but it is a
 * service with a free tier, a seat limit and a retention window, and the
 * funnel is the one number the operator must be able to read without logging
 * in to somebody else's dashboard. So the steps are rows in the product's own
 * database, counted by its own SQL, read through one route.
 *
 * **What is deliberately not here.** No event log, no properties, no session,
 * no path, no device. One row per account per step, holding a day and nothing
 * else — which is enough to answer the question and too little to reconstruct
 * what anybody did. A table that can hold exactly this cannot grow into a
 * behavioural record, and that is the point of the shape rather than an
 * accident of it.
 */

/**
 * The four steps, in order.
 *
 * Order matters: the report reads them as a funnel, so each is a subset of
 * the one before it in intent, even where the data does not enforce it. A
 * person who pays without ever capturing anything is possible and would show
 * as a step count larger than its predecessor — which is a signal worth
 * seeing rather than an inconsistency worth hiding.
 */
export const FUNNEL_STEPS = ['signed_up', 'first_capture', 'trial_started', 'paid'] as const;

export type FunnelStep = (typeof FUNNEL_STEPS)[number];

export function isFunnelStep(value: unknown): value is FunnelStep {
  return typeof value === 'string' && (FUNNEL_STEPS as readonly string[]).includes(value);
}

/** What each step means, for whoever reads the report in six months. */
export const STEP_MEANING: Readonly<Record<FunnelStep, string>> = {
  signed_up: 'An account exists and has asked the server for something.',
  first_capture: 'A transaction has been recorded — the product has been used once.',
  trial_started: 'A trial is running, however it began.',
  paid: 'A store or processor reported a purchase that is not a trial.',
};

export interface FunnelRow {
  readonly step: FunnelStep;
  readonly meaning: string;
  readonly count: number;
  /** Share of the step before it, 0–1. Null for the first step. */
  readonly ofPrevious: number | null;
  /** Share of the first step, 0–1. */
  readonly ofTop: number;
}

function share(count: number, of: number): number {
  return of === 0 ? 0 : count / of;
}

/**
 * The funnel, as rows ready to print.
 *
 * A missing step counts as zero rather than being left out: a step that
 * nobody has reached is the most interesting row in the table, and dropping
 * it is how a broken signup flow looks like a short report.
 */
export function funnelRows(counts: Partial<Record<FunnelStep, number>>): FunnelRow[] {
  const top = counts[FUNNEL_STEPS[0]] ?? 0;
  let previous: number | null = null;

  return FUNNEL_STEPS.map((step) => {
    const count = counts[step] ?? 0;
    const row: FunnelRow = {
      step,
      meaning: STEP_MEANING[step],
      count,
      ofPrevious: previous === null ? null : share(count, previous),
      ofTop: share(count, top),
    };
    previous = count;
    return row;
  });
}

/**
 * The middle value, or the mean of the middle two.
 *
 * A median rather than a mean because this is used on time-to-first-capture,
 * where one person who signed up in January and captured something in June
 * drags a mean somewhere nobody lives.
 */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

export interface Tally {
  readonly label: string;
  readonly count: number;
  readonly share: number;
}

/**
 * Counts to a sorted table, with a floor under the small ones.
 *
 * `minimum` folds anything below it into "other". Not for tidiness: a
 * free-text answer given by one person can identify them, and "1 × Reddit,
 * 1 × my brother sent it" in a report that gets pasted into a message is a
 * small, avoidable leak. Three is the usual floor and is the default.
 */
export function tally(
  counts: Readonly<Record<string, number>>,
  options: { minimum?: number; otherLabel?: string } = {},
): Tally[] {
  const minimum = options.minimum ?? 3;
  const otherLabel = options.otherLabel ?? 'other';

  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const rows: Tally[] = [];
  let folded = 0;

  for (const [label, count] of Object.entries(counts)) {
    if (count < minimum) folded += count;
    else rows.push({ label, count, share: share(count, total) });
  }

  rows.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  if (folded > 0) rows.push({ label: otherLabel, count: folded, share: share(folded, total) });
  return rows;
}

/** One line per row, for a terminal. */
export function formatFunnel(rows: readonly FunnelRow[]): string {
  const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;

  return rows
    .map((row) => {
      const of = row.ofPrevious === null ? '' : `  ${percent(row.ofPrevious)} of previous`;
      return `${row.step.padEnd(14)} ${String(row.count).padStart(6)}  ${percent(row.ofTop).padStart(6)} of top${of}`;
    })
    .join('\n');
}
