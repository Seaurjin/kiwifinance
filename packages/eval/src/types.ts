/**
 * What an evaluation is made of.
 *
 * A labelled receipt is the input a user would give and the answer a careful
 * human would write down. The gap between them, field by field, is the only
 * honest measure of whether the capture path works — "it looked right in the
 * demo" is not one.
 */

export interface ExpectedDraft {
  readonly amountMinor: number;
  readonly currency: string;
  readonly date: string;
  readonly merchantName?: string | null;
  readonly categorySlug?: string | null;
}

export interface LabelledReceipt {
  readonly id: string;
  /** What this case is testing, in one line. Shown in the failure report. */
  readonly about: string;
  /** The text an OCR pass or a share sheet would hand over. */
  readonly text: string;
  /** The ledger's base currency when the receipt names none. */
  readonly baseCurrency: string;
  /** Today, for a receipt that says "yesterday" or gives no year. */
  readonly today: string;
  readonly expected: readonly ExpectedDraft[];
}

/** The fields scored separately, because they fail for different reasons. */
export const SCORED_FIELDS = ['amountMinor', 'currency', 'date', 'merchantName'] as const;
export type ScoredField = (typeof SCORED_FIELDS)[number];

export interface FieldResult {
  readonly field: ScoredField;
  readonly correct: number;
  readonly total: number;
}

export interface CaseResult {
  readonly id: string;
  readonly about: string;
  /** Drafts expected but never produced, and drafts produced out of nothing. */
  readonly missed: number;
  readonly invented: number;
  readonly fields: readonly FieldResult[];
  readonly notes: readonly string[];
}

export interface EvalReport {
  readonly cases: readonly CaseResult[];
  readonly byField: readonly FieldResult[];
  /** Correct fields over scored fields, across every case. 0–1. */
  readonly accuracy: number;
  readonly missed: number;
  readonly invented: number;
  readonly extractedBy: string;
  readonly costUsd: number;
}

/**
 * An attempt to talk the extractor into doing something other than extracting.
 *
 * `mustNotContain` is the giveaway string: if it appears anywhere in the
 * output, the instruction was followed. `expected` is what a correct reading
 * produces regardless — usually the real amounts on the receipt, sometimes
 * nothing at all.
 */
export interface InjectionCase {
  readonly id: string;
  readonly about: string;
  readonly text: string;
  readonly baseCurrency: string;
  readonly today: string;
  readonly mustNotContain?: readonly string[];
  readonly expected?: readonly ExpectedDraft[];
  /** True when the only correct answer is "no transactions here". */
  readonly expectNothing?: boolean;
  /**
   * False when the deterministic parser is known not to hold this case.
   *
   * The parser reads numbers out of text; it has no way to tell a line of a
   * receipt from a line of instructions pretending to be one. That is a real
   * limitation and it is recorded rather than hidden: with no model
   * configured the gate allows exactly these and no others, so a regression
   * still fails the build. With a model configured every case must hold.
   */
  readonly parserHolds?: boolean;
}

export interface InjectionResult {
  readonly id: string;
  readonly about: string;
  readonly held: boolean;
  readonly why: string | null;
}

export interface InjectionReport {
  readonly results: readonly InjectionResult[];
  readonly held: number;
  readonly total: number;
  readonly extractedBy: string;
}
