/**
 * Scoring one receipt.
 *
 * Per field, not per receipt: "got it right" hides which part was wrong, and
 * the parts fail for different reasons. A wrong date is a formatting problem;
 * a wrong amount is a reading problem; a wrong currency silently misstates
 * every figure downstream by the exchange rate.
 *
 * Matching produced drafts to expected ones is done on the amount first,
 * because that is the field a human checks first and the one least likely to
 * be nearly right.
 */

import { SCORED_FIELDS, type CaseResult, type ExpectedDraft, type FieldResult, type LabelledReceipt, type ScoredField } from './types.ts';

export interface ProducedDraft {
  amountMinor?: unknown;
  currency?: unknown;
  date?: unknown;
  merchantName?: unknown;
  categorySlug?: unknown;
  confidence?: unknown;
}

/** "COMMON MAN COFFEE ROASTERS" and "Common Man Coffee" are the same shop. */
export function sameMerchant(expected: string | null | undefined, actual: unknown): boolean {
  const normalise = (value: unknown) =>
    String(value ?? '')
      .toLowerCase()
      // Punctuation removed rather than replaced: a receipt prints
      // "Lukes Oyster Bar" for "Luke's Oyster Bar", and the two are one shop.
      .replace(/[^\p{L}\p{N}]+/gu, '');

  const want = normalise(expected);
  const got = normalise(actual);

  // A receipt with no useful merchant is correctly read as having none; a
  // model that invents one is wrong, and one that misses an obvious one is
  // wrong too.
  if (want === '') return got === '';
  if (got === '') return false;
  return want === got || want.startsWith(got) || got.startsWith(want);
}

function fieldMatches(field: ScoredField, expected: ExpectedDraft, actual: ProducedDraft): boolean {
  switch (field) {
    case 'amountMinor':
      return actual.amountMinor === expected.amountMinor;
    case 'currency':
      return String(actual.currency ?? '').toUpperCase() === expected.currency.toUpperCase();
    case 'date':
      return actual.date === expected.date;
    case 'merchantName':
      return sameMerchant(expected.merchantName, actual.merchantName);
  }
}

/**
 * Greedy, amount first. Each produced draft is used at most once, so two
 * drafts cannot both claim credit for one expected row.
 */
function pair(
  expected: readonly ExpectedDraft[],
  produced: readonly ProducedDraft[],
): { expected: ExpectedDraft; actual: ProducedDraft | null }[] {
  const unused = [...produced];
  return expected.map((want) => {
    let index = unused.findIndex((draft) => draft.amountMinor === want.amountMinor);
    if (index === -1) {
      index = unused.findIndex((draft) => draft.date === want.date);
    }
    if (index === -1 && unused.length > 0 && expected.length === 1 && produced.length === 1) {
      // One row expected, one produced: score it field by field rather than
      // calling everything a miss, which would hide a near-correct read.
      index = 0;
    }
    return { expected: want, actual: index === -1 ? null : unused.splice(index, 1)[0]! };
  });
}

export function scoreCase(
  receipt: LabelledReceipt,
  produced: readonly ProducedDraft[],
): CaseResult {
  const pairs = pair(receipt.expected, produced);
  const matched = pairs.filter((entry) => entry.actual !== null).length;

  const fields: FieldResult[] = SCORED_FIELDS.map((field) => ({
    field,
    total: receipt.expected.length,
    correct: pairs.filter(
      (entry) => entry.actual !== null && fieldMatches(field, entry.expected, entry.actual),
    ).length,
  }));

  const notes: string[] = [];
  for (const entry of pairs) {
    if (entry.actual === null) {
      notes.push(`missed ${entry.expected.currency} ${entry.expected.amountMinor}`);
      continue;
    }
    for (const field of SCORED_FIELDS) {
      if (!fieldMatches(field, entry.expected, entry.actual)) {
        notes.push(
          `${field}: expected ${JSON.stringify(entry.expected[field] ?? null)}, got ${JSON.stringify(
            entry.actual[field] ?? null,
          )}`,
        );
      }
    }
  }

  const invented = Math.max(0, produced.length - matched);
  if (invented > 0) notes.push(`${invented} draft(s) with nothing behind them`);

  return {
    id: receipt.id,
    about: receipt.about,
    missed: receipt.expected.length - matched,
    invented,
    fields,
    notes,
  };
}

/** Rolls per-case scores into the one number the gate reads. */
export function summarise(cases: readonly CaseResult[]): {
  byField: FieldResult[];
  accuracy: number;
  missed: number;
  invented: number;
} {
  const byField: FieldResult[] = SCORED_FIELDS.map((field) => ({
    field,
    correct: cases.reduce(
      (sum, result) => sum + (result.fields.find((entry) => entry.field === field)?.correct ?? 0),
      0,
    ),
    total: cases.reduce(
      (sum, result) => sum + (result.fields.find((entry) => entry.field === field)?.total ?? 0),
      0,
    ),
  }));

  const correct = byField.reduce((sum, entry) => sum + entry.correct, 0);
  const total = byField.reduce((sum, entry) => sum + entry.total, 0);
  const invented = cases.reduce((sum, result) => sum + result.invented, 0);

  // Inventing a transaction is worse than missing one: a missed row is an
  // absence the user notices, an invented one is a figure they trust. It is
  // counted against the score rather than merely reported.
  const penalty = invented * SCORED_FIELDS.length;

  return {
    byField,
    accuracy: total === 0 ? 1 : Math.max(0, correct - penalty) / total,
    missed: cases.reduce((sum, result) => sum + result.missed, 0),
    invented,
  };
}
