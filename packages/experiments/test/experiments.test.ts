import { describe, expect, it } from 'vitest';

import {
  EXPERIMENTS,
  NEVER_VARIED,
  NOTHING_RUNNING,
  PAYWALL,
  TRIAL_LENGTH,
  assignmentsFor,
  controlOf,
  experimentById,
  isRunning,
  isVariantOf,
  paywallPolicyFor,
  resultOf,
  runningFromEnv,
  trialDaysFor,
  variantFor,
  variantsFor,
} from '../src/index.ts';

const userIds = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `user-${index}`);

describe('the catalogue', () => {
  it('gives every experiment a control as its first variant', () => {
    for (const experiment of EXPERIMENTS) {
      expect(experiment.variants.length).toBeGreaterThanOrEqual(2);
      expect(controlOf(experiment)).toBe(experiment.variants[0]);
    }
  });

  it('uses distinct ids for experiments and for the variants within one', () => {
    const ids = EXPERIMENTS.map((experiment) => experiment.id);
    expect(new Set(ids).size).toBe(ids.length);

    for (const experiment of EXPERIMENTS) {
      const variants = experiment.variants.map((variant) => variant.id);
      expect(new Set(variants).size).toBe(variants.length);
    }
  });

  it('writes the stopping rule down before the experiment runs', () => {
    for (const experiment of EXPERIMENTS) {
      expect(experiment.minimumPerVariant).toBeGreaterThanOrEqual(100);
      expect(experiment.question).toMatch(/\?$/);
    }
  });

  it('finds an experiment by id and refuses to invent one', () => {
    expect(experimentById('trial_length')).toBe(TRIAL_LENGTH);
    expect(experimentById('trial-length')).toBeNull();
    expect(experimentById('')).toBeNull();
  });

  it('knows which ids belong to which experiment', () => {
    expect(isVariantOf(TRIAL_LENGTH, 'seven')).toBe(true);
    expect(isVariantOf(TRIAL_LENGTH, 'firm')).toBe(false);
  });
});

describe('what no variant may touch', () => {
  it('names the price, the exit and the dismiss button', () => {
    expect(NEVER_VARIED).toContain('the price');
    expect(NEVER_VARIED).toContain('export');
    expect(NEVER_VARIED).toContain('account-deletion');
  });

  it('leaves every paywall variant dismissible, including ones added later', () => {
    for (const variant of PAYWALL.variants) {
      expect(paywallPolicyFor(variant.id).dismissible).toBe(true);
    }
    // And an id nobody has defined yet, which falls back to the soft arm.
    expect(paywallPolicyFor('whatever-ships-next').dismissible).toBe(true);
  });

  it('never hands out a zero-day trial', () => {
    for (const variant of TRIAL_LENGTH.variants) {
      expect(trialDaysFor(variant.id)).toBeGreaterThan(0);
    }
  });
});

describe('reading the flag', () => {
  it('runs nothing when the variable is unset', () => {
    const running = runningFromEnv({});
    expect(running.ids.size).toBe(0);
    expect(running.unknown).toEqual([]);
  });

  it('treats empty, off and none as nothing running', () => {
    for (const value of ['', '   ', 'off', 'none', 'OFF']) {
      expect(runningFromEnv({ KIWI_EXPERIMENTS: value }).ids.size).toBe(0);
    }
  });

  it('accepts commas, spaces and mixed case', () => {
    const running = runningFromEnv({ KIWI_EXPERIMENTS: 'Trial_Length, paywall' });
    expect(isRunning(running, TRIAL_LENGTH)).toBe(true);
    expect(isRunning(running, PAYWALL)).toBe(true);
  });

  it('reports a name that matches no experiment rather than ignoring it', () => {
    const running = runningFromEnv({ KIWI_EXPERIMENTS: 'trial-length,paywall' });
    expect(running.unknown).toEqual(['trial-length']);
    expect(isRunning(running, PAYWALL)).toBe(true);
    expect(isRunning(running, TRIAL_LENGTH)).toBe(false);
  });

  it('reports each unknown name once', () => {
    const running = runningFromEnv({ KIWI_EXPERIMENTS: 'nope nope nope' });
    expect(running.unknown).toEqual(['nope']);
  });
});

describe('assignment', () => {
  it('puts everyone on the control when nothing is running', () => {
    for (const userId of userIds(50)) {
      expect(variantFor(TRIAL_LENGTH, userId, NOTHING_RUNNING)).toBe('fourteen');
      expect(variantFor(PAYWALL, userId, NOTHING_RUNNING)).toBe('soft');
    }
  });

  it('defaults to nothing running when no flag is passed at all', () => {
    expect(variantFor(TRIAL_LENGTH, 'user-1')).toBe('fourteen');
    expect(variantsFor('user-1')).toEqual({ trial_length: 'fourteen', paywall: 'soft' });
  });

  it('gives the same user the same arm every time it is asked', () => {
    const running = runningFromEnv({ KIWI_EXPERIMENTS: 'trial_length' });
    const first = variantFor(TRIAL_LENGTH, 'user-7', running);
    for (let index = 0; index < 20; index += 1) {
      expect(variantFor(TRIAL_LENGTH, 'user-7', running)).toBe(first);
    }
  });

  it('only ever returns an arm the experiment defines', () => {
    const running = runningFromEnv({ KIWI_EXPERIMENTS: 'trial_length,paywall' });
    for (const userId of userIds(200)) {
      expect(isVariantOf(TRIAL_LENGTH, variantFor(TRIAL_LENGTH, userId, running))).toBe(true);
      expect(isVariantOf(PAYWALL, variantFor(PAYWALL, userId, running))).toBe(true);
    }
  });

  it('splits a population roughly evenly', () => {
    const running = runningFromEnv({ KIWI_EXPERIMENTS: 'trial_length' });
    const people = userIds(1_000);
    const short = people.filter((id) => variantFor(TRIAL_LENGTH, id, running) === 'seven').length;
    expect(short).toBeGreaterThan(400);
    expect(short).toBeLessThan(600);
  });

  it('splits the two experiments independently, so they do not measure one thing', () => {
    const running = runningFromEnv({ KIWI_EXPERIMENTS: 'trial_length,paywall' });
    const people = userIds(1_000);
    const agree = people.filter((id) => {
      const a = variantFor(TRIAL_LENGTH, id, running) === 'seven';
      const b = variantFor(PAYWALL, id, running) === 'firm';
      return a === b;
    }).length;
    // Perfectly correlated arms would be 1000 or 0 here.
    expect(agree).toBeGreaterThan(400);
    expect(agree).toBeLessThan(600);
  });

  it('gives an unresolved user the control rather than a coin toss', () => {
    const running = runningFromEnv({ KIWI_EXPERIMENTS: 'trial_length,paywall' });
    expect(variantFor(TRIAL_LENGTH, '', running)).toBe('fourteen');
    expect(variantFor(PAYWALL, '', running)).toBe('soft');
  });

  it('says which arms came from a running experiment and which from the flag being off', () => {
    const running = runningFromEnv({ KIWI_EXPERIMENTS: 'paywall' });
    const assignments = assignmentsFor('user-3', running);
    expect(assignments.find((a) => a.experiment === 'paywall')?.running).toBe(true);
    expect(assignments.find((a) => a.experiment === 'trial_length')?.running).toBe(false);
  });

  it('covers every experiment in the map it hands a client', () => {
    const variants = variantsFor('user-3', runningFromEnv({ KIWI_EXPERIMENTS: 'paywall' }));
    expect(Object.keys(variants).sort()).toEqual(EXPERIMENTS.map((e) => e.id).sort());
  });
});

describe('what the variants mean', () => {
  it('reads fourteen and seven days off the trial arms', () => {
    expect(trialDaysFor('fourteen')).toBe(14);
    expect(trialDaysFor('seven')).toBe(7);
  });

  it('falls back to the control length for an arm it does not recognise', () => {
    expect(trialDaysFor('thirty')).toBe(14);
    expect(trialDaysFor('')).toBe(14);
  });

  it('asks at the limit on the soft arm and at the first capture on the firm one', () => {
    expect(paywallPolicyFor('soft').showAt).toBe('limit');
    expect(paywallPolicyFor('firm').showAt).toBe('first_capture');
  });

  it('reminds sooner on the firm arm, which is the point of it', () => {
    expect(paywallPolicyFor('firm').remindAfterDays).toBeLessThan(
      paywallPolicyFor('soft').remindAfterDays,
    );
  });
});

describe('reading the result', () => {
  const membership = new Map<string, string>([
    ['a', 'fourteen'],
    ['b', 'fourteen'],
    ['c', 'seven'],
    ['d', 'seven'],
  ]);

  it('counts conversions inside each arm', () => {
    const result = resultOf({
      experiment: TRIAL_LENGTH,
      running: true,
      membership,
      reached: new Set(['a', 'b', 'c', 'd']),
      converted: new Set(['a', 'c', 'd']),
    });

    const fourteen = result.arms.find((arm) => arm.variant === 'fourteen');
    const seven = result.arms.find((arm) => arm.variant === 'seven');
    expect(fourteen).toMatchObject({ reached: 2, converted: 1, rate: 0.5 });
    expect(seven).toMatchObject({ reached: 2, converted: 2, rate: 1 });
  });

  it('ignores accounts that never reached the first step', () => {
    const result = resultOf({
      experiment: TRIAL_LENGTH,
      running: true,
      membership,
      reached: new Set(['a']),
      converted: new Set(['a', 'c']),
    });
    expect(result.arms.find((arm) => arm.variant === 'seven')?.reached).toBe(0);
    expect(result.arms.find((arm) => arm.variant === 'seven')?.rate).toBe(0);
  });

  it('refuses to be read before the arms are full', () => {
    const result = resultOf({
      experiment: TRIAL_LENGTH,
      running: true,
      membership,
      reached: new Set(['a', 'b', 'c', 'd']),
      converted: new Set(['c', 'd']),
    });
    expect(result.enoughData).toBe(false);
    expect(result.verdict).toMatch(/Too early/);
    expect(result.verdict).toMatch(/2 of 200/);
  });

  it('says the flag is off rather than reporting a flat result as an answer', () => {
    const result = resultOf({
      experiment: TRIAL_LENGTH,
      running: false,
      membership,
      reached: new Set(['a', 'b', 'c', 'd']),
      converted: new Set(['a']),
    });
    expect(result.verdict).toMatch(/Not running/);
  });

  it('calls a small gap no difference and says to stop', () => {
    const big = new Map<string, string>();
    const reached = new Set<string>();
    const converted = new Set<string>();
    for (let index = 0; index < 400; index += 1) {
      const id = `u${index}`;
      big.set(id, index % 2 === 0 ? 'fourteen' : 'seven');
      reached.add(id);
      // 50% on both arms exactly.
      if (index % 4 < 2) converted.add(id);
    }

    const result = resultOf({
      experiment: TRIAL_LENGTH,
      running: true,
      membership: big,
      reached,
      converted,
    });
    expect(result.enoughData).toBe(true);
    expect(result.verdict).toMatch(/No usable difference/);
    expect(result.verdict).toMatch(/Keep the control/);
  });

  it('names the leading arm once the gap is wide enough to act on', () => {
    const big = new Map<string, string>();
    const reached = new Set<string>();
    const converted = new Set<string>();
    for (let index = 0; index < 400; index += 1) {
      const id = `u${index}`;
      const seven = index % 2 === 1;
      big.set(id, seven ? 'seven' : 'fourteen');
      reached.add(id);
      // Seven converts at 80%, fourteen at 20%.
      if (seven ? index % 10 < 8 : index % 10 < 2) converted.add(id);
    }

    const result = resultOf({
      experiment: TRIAL_LENGTH,
      running: true,
      membership: big,
      reached,
      converted,
    });
    expect(result.verdict).toMatch(/^seven leads by/);
    expect(result.verdict).toMatch(/Ship it/);
  });

  it('reports an arm nobody landed in as zero rather than leaving it out', () => {
    const result = resultOf({
      experiment: PAYWALL,
      running: true,
      membership: new Map([['a', 'soft']]),
      reached: new Set(['a']),
      converted: new Set(['a']),
    });
    expect(result.arms).toHaveLength(2);
    expect(result.arms.find((arm) => arm.variant === 'firm')).toMatchObject({
      reached: 0,
      converted: 0,
      rate: 0,
    });
  });
});
