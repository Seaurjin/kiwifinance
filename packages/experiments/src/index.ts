/**
 * Two questions the product cannot answer by arguing about them.
 *
 * Is fourteen days the right trial, or does a shorter one convert better
 * because it is short enough to still be remembered? Does asking for the
 * trial at the first capture raise trial starts, or does it just move the
 * uninstall earlier? Nobody on this project knows, the published opinions
 * contradict each other, and the only instrument that settles it is the
 * product itself.
 *
 * So: a flag, a deterministic split, and a rule written down before the
 * numbers arrive.
 *
 * **Off by default.** `KIWI_EXPERIMENTS` is unset in every environment until
 * somebody sets it, and with it unset every user is on the control variant —
 * which is exactly the behaviour that shipped before this file existed. An
 * experiment framework whose default state changes the product is not a
 * framework, it is a second product nobody reviewed.
 *
 * **Assignment is a hash, not a row.** `variantFor` is a pure function of the
 * experiment id and the user id. There is no assignment table, no write on
 * first read, no chance of a user landing in both arms on two devices, and
 * nothing to delete when they delete their account. The cost is that the
 * split cannot be reweighted after the fact; for a two-arm test at this size
 * that is not a cost worth a table.
 *
 * **A variant may change what we ask for, never what somebody already has.**
 * The trial length is read once, when the trial starts, and stored as a date
 * (see the server's trial route). Turning this experiment on tomorrow cannot
 * shorten a trial that is running today, and turning it off cannot lengthen
 * one. `NEVER_VARIED` lists the rest, and a test asserts it.
 */

export interface Variant {
  readonly id: string;
  /** What this arm actually does, for whoever reads the results later. */
  readonly description: string;
}

export interface Experiment {
  readonly id: string;
  /** The question, phrased so that the answer could embarrass us. */
  readonly question: string;
  /**
   * How many accounts must land in *each* arm before the result is read.
   *
   * Written down here, before the experiment runs, because the alternative
   * is checking the dashboard daily and stopping on the first morning the
   * number you hoped for is ahead. At these volumes a difference under about
   * five percentage points will not be visible at all, and pretending
   * otherwise is how a product gets reorganised around noise.
   */
  readonly minimumPerVariant: number;
  /** The first is the control: what the product does with the flag unset. */
  readonly variants: readonly [Variant, ...Variant[]];
}

/**
 * Does a shorter trial convert better, or just end sooner?
 *
 * Fourteen days is also what the App Store introductory offer is configured
 * to, so the short arm is a Kiwi-side trial only — it cannot be run against
 * an App Store trial without changing the offer in App Store Connect, and
 * doing that mid-experiment would change the control too.
 */
export const TRIAL_LENGTH: Experiment = {
  id: 'trial_length',
  question: 'Does a seven-day trial convert better than fourteen, or does it just end sooner?',
  minimumPerVariant: 200,
  variants: [
    { id: 'fourteen', description: 'Fourteen days. The control, and what the App Store offer says.' },
    { id: 'seven', description: 'Seven days, which is short enough to still be remembered.' },
  ],
};

/**
 * Does asking earlier raise trial starts, or move the uninstall earlier?
 *
 * The soft arm waits until somebody hits the free limit, so the ask arrives
 * at the moment they wanted one more capture. The firm arm asks right after
 * the first capture, while the product has just worked for the first time.
 * Both are defensible and they cannot both be best.
 */
export const PAYWALL: Experiment = {
  id: 'paywall',
  question: 'Does asking at the first capture raise trial starts, or move the uninstall earlier?',
  minimumPerVariant: 200,
  variants: [
    { id: 'soft', description: 'Ask at the free limit, and remind a week later.' },
    { id: 'firm', description: 'Ask after the first capture, and remind two days later.' },
  ],
};

export const EXPERIMENTS: readonly Experiment[] = [TRIAL_LENGTH, PAYWALL];

export function experimentById(id: string): Experiment | null {
  return EXPERIMENTS.find((experiment) => experiment.id === id) ?? null;
}

export function controlOf(experiment: Experiment): Variant {
  return experiment.variants[0];
}

export function isVariantOf(experiment: Experiment, variantId: string): boolean {
  return experiment.variants.some((variant) => variant.id === variantId);
}

/**
 * Things no variant may touch.
 *
 * Kept as a list a test can read rather than as a paragraph somebody can
 * mean well about. A/B testing the price is how two users on the same plan
 * find out they paid different amounts; A/B testing the exit is how a
 * finance app earns the reputation it deserves (P-3).
 */
export const NEVER_VARIED = [
  'the price',
  'what a plan includes once it is paid for',
  'export',
  'backup',
  'account-deletion',
  'whether a paywall can be dismissed',
] as const;

// ---------------------------------------------------------------------------
// Which of them are running
// ---------------------------------------------------------------------------

export interface Running {
  readonly ids: ReadonlySet<string>;
  /**
   * Names in the variable that match no experiment.
   *
   * Returned rather than ignored: `KIWI_EXPERIMENTS=trial-length` is a typo
   * that silently runs nothing, and an operator who set a variable and saw no
   * error will spend a fortnight reading a flat result as an answer.
   */
  readonly unknown: readonly string[];
}

export const NOTHING_RUNNING: Running = { ids: new Set(), unknown: [] };

export function isRunning(running: Running, experiment: Experiment): boolean {
  return running.ids.has(experiment.id);
}

/**
 * Reads `KIWI_EXPERIMENTS`.
 *
 * Comma- or space-separated ids. Unset, empty, `off` and `none` all mean
 * nothing is running, which is also what any value means that names no real
 * experiment.
 */
export function runningFromEnv(env: Record<string, string | undefined> = process.env): Running {
  const raw = env['KIWI_EXPERIMENTS'] ?? '';
  const names = raw
    .split(/[,\s]+/)
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== '' && name !== 'off' && name !== 'none');

  const ids = new Set<string>();
  const unknown: string[] = [];
  for (const name of names) {
    if (experimentById(name) !== null) ids.add(name);
    else if (!unknown.includes(name)) unknown.push(name);
  }
  return { ids, unknown };
}

// ---------------------------------------------------------------------------
// Assignment
// ---------------------------------------------------------------------------

/**
 * Murmur3's finaliser: the avalanche step, without which this is broken.
 *
 * FNV-1a alone cannot be used here, and the test that splits two experiments
 * across the same population is what proved it. FNV-1a's multiplier is odd,
 * so modulo two the whole loop collapses to a parity: the lowest bit of the
 * digest is the XOR of the lowest bits of every input byte. Two experiments
 * whose id prefixes differ in that parity therefore land every single user in
 * opposite arms — `trial_length` put everyone in `seven` into `soft`, with
 * zero overlap, which is two experiments measuring one thing and a result
 * that would have been read as real.
 *
 * This mixes the high bits down, so `% 2` depends on the whole digest.
 */
function mix(input: number): number {
  let value = input >>> 0;
  value ^= value >>> 16;
  value = Math.imul(value, 0x85ebca6b);
  value ^= value >>> 13;
  value = Math.imul(value, 0xc2b2ae35);
  value ^= value >>> 16;
  return value >>> 0;
}

/**
 * FNV-1a, 32-bit, then avalanched.
 *
 * Not a cryptographic hash and does not need to be: nothing here is secret,
 * and an attacker who can pick their own arm has won a seven-day trial. It is
 * here instead of `node:crypto` so this package stays importable from the
 * iPhone app, which reads the same variant to decide where to put the ask.
 */
function hash(input: string): number {
  let value = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    value ^= input.charCodeAt(index);
    value = Math.imul(value, 0x01000193);
  }
  return mix(value);
}

/**
 * Which arm this user is in.
 *
 * Stable for a given user and experiment, for as long as both ids exist. The
 * experiment id is part of the hashed string so that a user who lands in the
 * second arm of one test is no more likely than anyone else to land in the
 * second arm of the next — two experiments splitting the same population the
 * same way is two experiments measuring one thing.
 *
 * Returns the control whenever the experiment is not running, and for an
 * empty user id, so a caller that has not resolved a user yet gets the
 * shipped behaviour rather than a coin toss.
 */
export function variantFor(
  experiment: Experiment,
  userId: string,
  running: Running = NOTHING_RUNNING,
): string {
  if (userId === '' || !isRunning(running, experiment)) return controlOf(experiment).id;
  const index = hash(`${experiment.id}:${userId}`) % experiment.variants.length;
  return (experiment.variants[index] as Variant).id;
}

export interface Assignment {
  readonly experiment: string;
  readonly variant: string;
  /** False when the control was handed out because the flag is off. */
  readonly running: boolean;
}

/** Every experiment's answer for one user, running or not. */
export function assignmentsFor(userId: string, running: Running = NOTHING_RUNNING): Assignment[] {
  return EXPERIMENTS.map((experiment) => ({
    experiment: experiment.id,
    variant: variantFor(experiment, userId, running),
    running: isRunning(running, experiment),
  }));
}

/** The assignments as a plain object, which is what clients want to read. */
export function variantsFor(
  userId: string,
  running: Running = NOTHING_RUNNING,
): Record<string, string> {
  const variants: Record<string, string> = {};
  for (const assignment of assignmentsFor(userId, running)) {
    variants[assignment.experiment] = assignment.variant;
  }
  return variants;
}

// ---------------------------------------------------------------------------
// What each variant actually means
// ---------------------------------------------------------------------------

/**
 * How long a trial started right now should run.
 *
 * Read once, at the moment the trial starts, and then stored as a date. An
 * unrecognised variant gets the control's fourteen days rather than throwing:
 * a bad flag should cost an experiment, not a sign-up.
 */
export function trialDaysFor(variant: string): number {
  return variant === 'seven' ? 7 : 14;
}

export interface PaywallPolicy {
  /** Where in the flow the ask appears. */
  readonly showAt: 'limit' | 'first_capture';
  /**
   * Always true, in every arm.
   *
   * A modal with no way out, in an app with a free tier, is an App Store
   * review rejection and, separately, a thing we are not willing to ship. It
   * is a field rather than an absence so that a test can assert it of every
   * variant, including ones added later.
   */
  readonly dismissible: true;
  /** Days before the ask is allowed to appear again once dismissed. */
  readonly remindAfterDays: number;
}

export function paywallPolicyFor(variant: string): PaywallPolicy {
  if (variant === 'firm') {
    return { showAt: 'first_capture', dismissible: true, remindAfterDays: 2 };
  }
  return { showAt: 'limit', dismissible: true, remindAfterDays: 7 };
}

// ---------------------------------------------------------------------------
// Reading the result
// ---------------------------------------------------------------------------

export interface ArmResult {
  readonly variant: string;
  readonly description: string;
  /** Accounts in this arm that reached the first of the two steps. */
  readonly reached: number;
  /** Accounts in this arm that reached the second. */
  readonly converted: number;
  /** converted / reached, 0 when nobody reached. */
  readonly rate: number;
}

export interface ExperimentResult {
  readonly experiment: string;
  readonly question: string;
  readonly running: boolean;
  readonly arms: readonly ArmResult[];
  /** True once every arm has at least `minimumPerVariant` accounts in it. */
  readonly enoughData: boolean;
  /**
   * What to do about it, in a sentence.
   *
   * Computed rather than written by whoever is reading the dashboard that
   * morning, because the whole value of a stopping rule is that it was fixed
   * before the numbers were visible.
   */
  readonly verdict: string;
}

/** Percentage points between the best and second-best arm. */
function spread(arms: readonly ArmResult[]): number {
  if (arms.length < 2) return 0;
  const sorted = [...arms].sort((a, b) => b.rate - a.rate);
  return ((sorted[0] as ArmResult).rate - (sorted[1] as ArmResult).rate) * 100;
}

/**
 * The arms, the rates, and whether the result may be acted on yet.
 *
 * `membership` maps a user id to its variant; `reached` and `converted` are
 * the sets of user ids that got to each step. The caller builds those from
 * the funnel table, so no identifier reaches this module's output.
 */
export function resultOf(input: {
  experiment: Experiment;
  running: boolean;
  membership: ReadonlyMap<string, string>;
  reached: ReadonlySet<string>;
  converted: ReadonlySet<string>;
}): ExperimentResult {
  const arms: ArmResult[] = input.experiment.variants.map((variant) => {
    let reached = 0;
    let converted = 0;
    for (const [userId, assigned] of input.membership) {
      if (assigned !== variant.id) continue;
      if (!input.reached.has(userId)) continue;
      reached += 1;
      if (input.converted.has(userId)) converted += 1;
    }
    return {
      variant: variant.id,
      description: variant.description,
      reached,
      converted,
      rate: reached === 0 ? 0 : converted / reached,
    };
  });

  const enoughData = arms.every((arm) => arm.reached >= input.experiment.minimumPerVariant);

  let verdict: string;
  if (!input.running) {
    verdict = 'Not running. Everyone is on the control.';
  } else if (!enoughData) {
    const short = arms
      .filter((arm) => arm.reached < input.experiment.minimumPerVariant)
      .map((arm) => `${arm.variant} has ${arm.reached} of ${input.experiment.minimumPerVariant}`)
      .join('; ');
    verdict = `Too early. ${short}. Do not read the rates yet.`;
  } else {
    const gap = spread(arms);
    const best = [...arms].sort((a, b) => b.rate - a.rate)[0] as ArmResult;
    verdict =
      gap < 5
        ? `No usable difference (${gap.toFixed(1)} points). Keep the control and stop the test.`
        : `${best.variant} leads by ${gap.toFixed(1)} points. Ship it and stop the test.`;
  }

  return {
    experiment: input.experiment.id,
    question: input.experiment.question,
    running: input.running,
    arms,
    enoughData,
    verdict,
  };
}
