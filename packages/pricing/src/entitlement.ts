/**
 * What a given user is allowed to do today.
 *
 * Two rules this module exists to keep.
 *
 * **A paywall in the client is a suggestion.** The API is a public HTTP
 * surface with an MCP server attached to it: anybody holding a token can call
 * it directly, and Pro exists precisely so that they do. So the limits are
 * resolved here, on the server, from stored state — the client reads the same
 * figures only so it can say what is about to happen before it happens.
 *
 * **Nothing that is already the user's gets locked up.** Export, backup and
 * deletion are never gated, on any plan, including after a subscription
 * lapses (P-3). A plan decides how much new work Kiwi will do for someone,
 * never whether they can get their own ledger back out. Charging for the exit
 * is how a finance app earns a reputation it deserves.
 */

import { TRIAL_DAYS, TRIAL_GRANTS, type PlanId } from './plans.ts';

/** What the store told us, as stored. */
export interface Subscription {
  /** The plan the receipt is for, or 'free' when there is no receipt. */
  readonly plan: PlanId;
  /** When the current period ends, ISO 8601. Null for free. */
  readonly expiresAt: string | null;
  /** When the trial ends, ISO 8601. Null when none was started. */
  readonly trialEndsAt: string | null;
  /** True while the store is retrying a failed payment. */
  readonly inGracePeriod?: boolean;
}

export const NO_SUBSCRIPTION: Subscription = {
  plan: 'free',
  expiresAt: null,
  trialEndsAt: null,
};

export interface Limits {
  /** AI captures a month. Null is unlimited. */
  readonly aiCapturesPerMonth: number | null;
  /** Personalised (planner-generated) reports a month. */
  readonly personalisedReportsPerMonth: number | null;
  /** Standard reports available. Null is all of them. */
  readonly standardReports: number | null;
  /** Whether the MCP server will answer for this user. */
  readonly mcp: boolean;
  /** Whether a ledger may hold more than one currency. */
  readonly multiCurrency: boolean;
}

export const LIMITS: Readonly<Record<PlanId, Limits>> = {
  free: {
    // Enough to capture most of a month and see whether it holds up, which is
    // the only thing a trial of this product can usefully demonstrate.
    aiCapturesPerMonth: 30,
    personalisedReportsPerMonth: 0,
    standardReports: 3,
    mcp: false,
    multiCurrency: false,
  },
  plus: {
    aiCapturesPerMonth: null,
    personalisedReportsPerMonth: 10,
    standardReports: null,
    mcp: false,
    multiCurrency: true,
  },
  pro: {
    aiCapturesPerMonth: null,
    personalisedReportsPerMonth: null,
    standardReports: null,
    mcp: true,
    multiCurrency: true,
  },
};

export interface Entitlement {
  /** The plan whose limits apply right now. */
  readonly plan: PlanId;
  readonly limits: Limits;
  /** True while the trial is what is granting the plan. */
  readonly onTrial: boolean;
  /** Days left of the trial, 0 when not on one. */
  readonly trialDaysLeft: number;
  /** True when a paid plan has lapsed and free limits now apply. */
  readonly lapsed: boolean;
}

function daysBetween(fromIso: string, toIso: string): number {
  const from = Date.parse(fromIso);
  const to = Date.parse(toIso);
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.ceil((to - from) / 86_400_000);
}

function stillValid(iso: string | null, nowIso: string): boolean {
  if (iso === null) return false;
  const at = Date.parse(iso);
  const now = Date.parse(nowIso);
  if (Number.isNaN(at) || Number.isNaN(now)) return false;
  return at > now;
}

/**
 * Resolves the plan in force.
 *
 * A paid subscription wins over a trial; a trial wins over free. A lapsed
 * subscription falls back to free limits rather than locking the account,
 * and says so, so the UI can offer to resubscribe instead of showing an
 * error.
 *
 * During the store's grace period — a card that failed and is being retried —
 * the paid plan still applies. The payment usually goes through, and
 * downgrading someone mid-retry over their bank's fraud check is a support
 * ticket and a cancellation.
 */
export function entitlementOf(subscription: Subscription, nowIso: string): Entitlement {
  const paidValid =
    subscription.plan !== 'free' &&
    (stillValid(subscription.expiresAt, nowIso) || subscription.inGracePeriod === true);

  if (paidValid) {
    return {
      plan: subscription.plan,
      limits: LIMITS[subscription.plan],
      onTrial: false,
      trialDaysLeft: 0,
      lapsed: false,
    };
  }

  if (stillValid(subscription.trialEndsAt, nowIso)) {
    return {
      plan: TRIAL_GRANTS,
      limits: LIMITS[TRIAL_GRANTS],
      onTrial: true,
      trialDaysLeft: Math.max(0, daysBetween(nowIso, subscription.trialEndsAt!)),
      lapsed: false,
    };
  }

  return {
    plan: 'free',
    limits: LIMITS.free,
    onTrial: false,
    trialDaysLeft: 0,
    // A trial that ended is not a lapse — nothing was ever paid for.
    lapsed: subscription.plan !== 'free',
  };
}

/**
 * The moment a trial started now would end.
 *
 * `days` exists for the trial-length experiment, which hands a different
 * number to some accounts. It is applied *here*, once, at the moment the
 * trial starts, and the result is stored as a date — so turning that
 * experiment on tomorrow cannot shorten a trial running today, and turning it
 * off cannot lengthen one. A variant may change what we offer; it may never
 * change what somebody already has.
 *
 * A number that is not a positive, finite day count falls back to the
 * standard fourteen rather than throwing. A misconfigured flag should cost an
 * experiment, not a sign-up.
 */
export function trialEndingAt(startedAtIso: string, days: number = TRIAL_DAYS): string {
  const start = Date.parse(startedAtIso);
  if (Number.isNaN(start)) throw new Error(`Not a date: ${startedAtIso}`);
  const length = Number.isFinite(days) && days > 0 ? Math.floor(days) : TRIAL_DAYS;
  return new Date(start + length * 86_400_000).toISOString();
}

export interface Allowance {
  readonly allowed: boolean;
  /** Null when the limit is unlimited. */
  readonly limit: number | null;
  readonly used: number;
  readonly remaining: number | null;
  /** Set when refused, in words a user can act on. */
  readonly reason?: string;
}

/**
 * Whether one more of something is within the plan.
 *
 * Returns the figures rather than a bare boolean so the caller can say "3 of
 * your 30 captures left this month" without recomputing anything — and so
 * that the sentence in the client and the decision on the server cannot
 * disagree.
 */
export function withinLimit(input: {
  limit: number | null;
  used: number;
  what: string;
  upgradeTo: string;
}): Allowance {
  if (input.limit === null) {
    return { allowed: true, limit: null, used: input.used, remaining: null };
  }
  const remaining = Math.max(0, input.limit - input.used);
  if (remaining > 0) {
    return { allowed: true, limit: input.limit, used: input.used, remaining };
  }
  return {
    allowed: false,
    limit: input.limit,
    used: input.used,
    remaining: 0,
    reason: `You have used all ${input.limit} ${input.what} this month. ${input.upgradeTo}`,
  };
}

/**
 * Things no plan may withhold.
 *
 * Kept as a list rather than as a comment so a test can assert it, and so
 * that adding a gate to one of them has to be a deliberate edit to a file
 * that says why it must not be.
 */
export const NEVER_GATED = [
  'export',
  'backup',
  'account-deletion',
  'manual-entry',
  'reading-your-own-data',
] as const;
