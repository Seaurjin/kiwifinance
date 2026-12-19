/**
 * The ceiling on what the models may cost.
 *
 * Before there is revenue, the frightening failure is not a wrong figure —
 * the engine computes those — it is a loop, a retry storm or one enthusiastic
 * user turning a pay-as-you-go key into a bill nobody budgeted for. A cap
 * that lives in a dashboard is a cap you find out about afterwards.
 *
 * Two limits, because they fail differently:
 *
 *   **A monthly ceiling** across everyone. Past it, nothing more is spent at
 *   all until the month turns.
 *
 *   **A daily per-user limit.** One account cannot spend the whole month's
 *   budget in an afternoon, whether through enthusiasm or a bug in a client.
 *
 * Neither limit returns an error. Past either, extraction falls back to the
 * deterministic parser: a capture still works, it is just read less well, and
 * the user is told which read it. Refusing to record a purchase because the
 * operator is out of budget would be the wrong way round.
 */

export interface BudgetLimits {
  /** Dollars, across all users, per calendar month. */
  readonly monthlyUsd: number;
  /** Paid calls one user may make in a rolling 24 hours. */
  readonly userDailyCalls: number;
}

export const DEFAULT_LIMITS: BudgetLimits = {
  monthlyUsd: 10,
  userDailyCalls: 50,
};

/**
 * What the guard needs to know. A tiny interface rather than the store
 * itself, so the budget logic can be tested without a database and so the
 * ledger package does not have to know what a budget is.
 */
export interface UsageLedger {
  /** Dollars spent in the given YYYY-MM. */
  aiSpendThisMonth(month: string): number;
  /** Paid calls by one user since an ISO instant. */
  aiCallsSince(userId: string, since: string): number;
  recordAiUsage(input: {
    userId: string;
    task: string;
    provider: string;
    model: string;
    costUsd: number;
  }): void;
}

export type BudgetDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: 'monthly_budget' | 'user_daily_calls'; readonly detail: string };

export interface BudgetGuard {
  readonly limits: BudgetLimits;
  /** One line for the startup log. */
  readonly describe: string;
  /** Asked before a paid call. Never throws: it answers. */
  check(userId: string): BudgetDecision;
  /** Called after one. Only paid calls count — the parser is free. */
  record(input: { userId: string; task: string; provider: string; model: string; costUsd: number }): void;
  /** For the operator's own view: what has been spent this month. */
  spentThisMonth(): number;
}

export interface BudgetGuardOptions {
  readonly usage: UsageLedger;
  readonly limits?: Partial<BudgetLimits> | undefined;
  /** Injected, never read from the clock, so the tests are not time-dependent. */
  readonly now?: (() => Date) | undefined;
}

export function createBudgetGuard(options: BudgetGuardOptions): BudgetGuard {
  const limits: BudgetLimits = { ...DEFAULT_LIMITS, ...options.limits };
  const now = options.now ?? (() => new Date());

  return {
    limits,
    describe: `budget: $${limits.monthlyUsd}/month, ${limits.userDailyCalls} calls/user/day, then the parser`,

    check(userId) {
      const month = now().toISOString().slice(0, 7);
      const spent = options.usage.aiSpendThisMonth(month);

      if (spent >= limits.monthlyUsd) {
        return {
          allowed: false,
          reason: 'monthly_budget',
          detail: `$${spent.toFixed(2)} of $${limits.monthlyUsd} spent this month`,
        };
      }

      const since = new Date(now().getTime() - 24 * 60 * 60 * 1000).toISOString();
      const calls = options.usage.aiCallsSince(userId, since);

      if (calls >= limits.userDailyCalls) {
        return {
          allowed: false,
          reason: 'user_daily_calls',
          detail: `${calls} of ${limits.userDailyCalls} calls in the last 24 hours`,
        };
      }

      return { allowed: true };
    },

    record(input) {
      // A free call is still a call for the daily limit — a user hammering
      // the parser is a different problem, but it is not this one's, and
      // recording zero-cost rows would make the per-user count meaningless
      // for the thing it protects.
      if (input.costUsd <= 0) return;
      options.usage.recordAiUsage(input);
    },

    spentThisMonth() {
      return options.usage.aiSpendThisMonth(now().toISOString().slice(0, 7));
    },
  };
}

/** Limits from the environment, so a cap is a deploy variable. */
export function limitsFromEnv(env: NodeJS.ProcessEnv = process.env): BudgetLimits {
  const monthly = Number(env['AI_MONTHLY_BUDGET_USD'] ?? DEFAULT_LIMITS.monthlyUsd);
  const daily = Number(env['AI_USER_DAILY_CALLS'] ?? DEFAULT_LIMITS.userDailyCalls);

  return {
    // A nonsensical value falls back to the default rather than to no limit:
    // a typo in a deploy variable must not remove the ceiling.
    monthlyUsd: Number.isFinite(monthly) && monthly > 0 ? monthly : DEFAULT_LIMITS.monthlyUsd,
    userDailyCalls: Number.isFinite(daily) && daily > 0 ? daily : DEFAULT_LIMITS.userDailyCalls,
  };
}
