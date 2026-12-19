/**
 * The spend ceiling.
 *
 * The case that matters is the one at the edge: at the cap, not past it. A
 * guard that only stops you once you are over has already let the call
 * through that took you over.
 */

import {
  DEFAULT_LIMITS,
  createBudgetGuard,
  createExtractionRouter,
  limitsFromEnv,
  type UsageLedger,
} from '@kiwi/model-router';
import { describe, expect, it, vi } from 'vitest';

const NOW = new Date('2026-12-19T12:00:00.000Z');

/** An in-memory stand-in for the store's three usage methods. */
function ledger(rows: { userId: string; costUsd: number; at: string }[] = []): UsageLedger {
  const all = [...rows];
  return {
    aiSpendThisMonth: (month) =>
      all.filter((row) => row.at.startsWith(month)).reduce((sum, row) => sum + row.costUsd, 0),
    aiCallsSince: (userId, since) =>
      all.filter((row) => row.userId === userId && row.at >= since).length,
    recordAiUsage: (input) => all.push({ userId: input.userId, costUsd: input.costUsd, at: NOW.toISOString() }),
  };
}

const guardOver = (rows: Parameters<typeof ledger>[0], limits?: Partial<typeof DEFAULT_LIMITS>) =>
  createBudgetGuard({ usage: ledger(rows), limits, now: () => NOW });

describe('the monthly ceiling', () => {
  it('allows a call while there is budget left', () => {
    const guard = guardOver([{ userId: 'a', costUsd: 4, at: '2026-12-01T00:00:00.000Z' }], {
      monthlyUsd: 10,
    });
    expect(guard.check('a')).toEqual({ allowed: true });
    expect(guard.spentThisMonth()).toBe(4);
  });

  it('stops at the cap, not past it', () => {
    // Stopping only once you are over means the call that took you over got
    // through.
    const guard = guardOver([{ userId: 'a', costUsd: 10, at: '2026-12-02T00:00:00.000Z' }], {
      monthlyUsd: 10,
    });
    expect(guard.check('a')).toMatchObject({ allowed: false, reason: 'monthly_budget' });
  });

  it('says how much of what has gone, because the number is the decision', () => {
    const guard = guardOver([{ userId: 'a', costUsd: 12.5, at: '2026-12-02T00:00:00.000Z' }], {
      monthlyUsd: 10,
    });
    const decision = guard.check('a');
    expect(decision.allowed).toBe(false);
    expect(decision.allowed === false && decision.detail).toBe('$12.50 of $10 spent this month');
  });

  it('ignores last month, because the budget is monthly', () => {
    const guard = guardOver([{ userId: 'a', costUsd: 99, at: '2026-11-30T23:59:00.000Z' }], {
      monthlyUsd: 10,
    });
    expect(guard.check('a')).toEqual({ allowed: true });
  });
});

describe('the per-user daily limit', () => {
  const callsBy = (userId: string, count: number, at: string) =>
    Array.from({ length: count }, () => ({ userId, costUsd: 0.01, at }));

  it('stops one account spending the month in an afternoon', () => {
    const guard = guardOver(callsBy('busy', 50, '2026-12-19T09:00:00.000Z'), {
      monthlyUsd: 100,
      userDailyCalls: 50,
    });
    expect(guard.check('busy')).toMatchObject({ allowed: false, reason: 'user_daily_calls' });
  });

  it('does not punish everybody else for it', () => {
    const guard = guardOver(callsBy('busy', 50, '2026-12-19T09:00:00.000Z'), {
      monthlyUsd: 100,
      userDailyCalls: 50,
    });
    expect(guard.check('somebody-else')).toEqual({ allowed: true });
  });

  it('rolls, rather than resetting at midnight', () => {
    // Yesterday morning is outside the window even though it is "yesterday".
    const guard = guardOver(callsBy('busy', 50, '2026-12-18T06:00:00.000Z'), {
      userDailyCalls: 50,
    });
    expect(guard.check('busy')).toEqual({ allowed: true });
  });
});

describe('recording', () => {
  it('counts a paid call', () => {
    const usage = ledger();
    const record = vi.spyOn(usage, 'recordAiUsage');
    const guard = createBudgetGuard({ usage, now: () => NOW });

    guard.record({ userId: 'a', task: 'extract', provider: 'google', model: 'm', costUsd: 0.004 });
    expect(record).toHaveBeenCalledOnce();
  });

  it('ignores a free one, so the limit keeps protecting what it is for', () => {
    const usage = ledger();
    const record = vi.spyOn(usage, 'recordAiUsage');
    const guard = createBudgetGuard({ usage, now: () => NOW });

    guard.record({ userId: 'a', task: 'extract', provider: 'stub', model: 'deterministic', costUsd: 0 });
    expect(record).not.toHaveBeenCalled();
  });
});

describe('limits from the environment', () => {
  it('takes what it is given', () => {
    expect(limitsFromEnv({ AI_MONTHLY_BUDGET_USD: '25', AI_USER_DAILY_CALLS: '5' } as NodeJS.ProcessEnv)).toEqual({
      monthlyUsd: 25,
      userDailyCalls: 5,
    });
  });

  it('falls back to the default rather than to no limit', () => {
    // A typo in a deploy variable must not remove the ceiling.
    expect(limitsFromEnv({ AI_MONTHLY_BUDGET_USD: 'lots' } as NodeJS.ProcessEnv).monthlyUsd).toBe(
      DEFAULT_LIMITS.monthlyUsd,
    );
    expect(limitsFromEnv({ AI_MONTHLY_BUDGET_USD: '0' } as NodeJS.ProcessEnv).monthlyUsd).toBe(
      DEFAULT_LIMITS.monthlyUsd,
    );
    expect(limitsFromEnv({ AI_USER_DAILY_CALLS: '-5' } as NodeJS.ProcessEnv).userDailyCalls).toBe(
      DEFAULT_LIMITS.userDailyCalls,
    );
  });
});

describe('what the extractor does about it', () => {
  const overBudget = guardOver([{ userId: 'a', costUsd: 999, at: '2026-12-01T00:00:00.000Z' }], {
    monthlyUsd: 10,
  });

  it('builds a router with no model in it at all', async () => {
    // Not a check inside the call: past the cap there is no code path that
    // can spend anything.
    const setup = createExtractionRouter({
      baseCurrency: 'SGD',
      today: '2026-12-19',
      apiKey: 'a-real-looking-key',
      budget: overBudget,
      userId: 'a',
      fetch: (() => {
        throw new Error('the model must not be called past the cap');
      }) as unknown as typeof fetch,
    });

    expect(setup.provider).toBe('stub');
    expect(setup.readsImages).toBe(false);
    expect(setup.withheld).toMatchObject({ reason: 'monthly_budget' });
    expect(setup.describe).toContain('budget reached');

    // And it still reads the capture, rather than refusing it.
    const result = await setup.router.run<{ drafts: { amountMinor: number }[] }>({
      task: 'extract',
      region: 'global',
      input: { text: 'lunch 35' },
    });
    expect(result.output.drafts[0]?.amountMinor).toBe(-3_500);
  });

  it('uses the model again while there is budget', () => {
    const setup = createExtractionRouter({
      baseCurrency: 'SGD',
      today: '2026-12-19',
      apiKey: 'a-real-looking-key',
      budget: guardOver([], { monthlyUsd: 10 }),
      userId: 'a',
    });

    expect(setup.provider).toBe('gemini');
    expect(setup.withheld).toBeUndefined();
  });

  it('says nothing about a budget when no model was configured anyway', () => {
    const setup = createExtractionRouter({ baseCurrency: 'SGD', today: '2026-12-19', budget: overBudget });
    expect(setup.withheld).toBeUndefined();
    expect(setup.describe).toContain('no GEMINI_API_KEY');
  });
});
