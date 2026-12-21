/**
 * What Kiwi costs, in one place.
 *
 * Prices are integer minor units with an explicit currency, the same as every
 * other amount in this codebase (P-2). That is not pedantry about our own
 * price list: `7.99 * 100` is 798.9999999999999 in IEEE 754, and a price that
 * is a cent out is the kind of thing that reaches a customer's card
 * statement. Written as 799 it cannot be.
 *
 * Everything a person sees — the App Store products, the landing page, the
 * paywall, the docs — is derived from this file. Three copies of a price list
 * is three chances to run a promotion the App Store does not know about.
 *
 * The App Store is still the authority on what was actually charged. These
 * figures are what we *ask* for; a receipt is what was *paid*, and the
 * entitlement is read from the receipt, never from here.
 */

export type PlanId = 'free' | 'plus' | 'pro';
export type BillingPeriod = 'monthly' | 'yearly';

export interface Price {
  readonly amountMinor: number;
  readonly currency: string;
  /** The App Store / RevenueCat product identifier. */
  readonly productId: string;
}

export interface Plan {
  readonly id: PlanId;
  readonly name: string;
  readonly tagline: string;
  readonly monthly?: Price;
  readonly yearly?: Price;
  readonly features: readonly string[];
}

/** 14 days, which is also what the App Store introductory offer is set to. */
export const TRIAL_DAYS = 14;

/**
 * The trial grants Plus, not Pro.
 *
 * Trialling the most expensive plan converts worse: the trial sets the
 * expectation, and a user who spends two weeks on Pro experiences the Plus
 * they then pay for as a downgrade. Plus is also the plan the price is
 * designed around.
 */
export const TRIAL_GRANTS: PlanId = 'plus';

export const PLANS: readonly Plan[] = [
  {
    id: 'free',
    name: 'Free',
    tagline: 'Enough to keep a month honest.',
    features: [
      'Unlimited manual entry',
      'Three standard reports',
      'Full export, always',
    ],
  },
  {
    id: 'plus',
    name: 'Plus',
    tagline: 'The capture layer, without counting.',
    monthly: { amountMinor: 799, currency: 'USD', productId: 'kiwi_plus_monthly' },
    yearly: { amountMinor: 5_999, currency: 'USD', productId: 'kiwi_plus_yearly' },
    features: [
      'Unlimited AI capture',
      'All standard reports',
      'Multi-currency',
      'Ten personalised reports a month',
    ],
  },
  {
    id: 'pro',
    name: 'Pro',
    tagline: 'Your data, in your own AI.',
    monthly: { amountMinor: 1_499, currency: 'USD', productId: 'kiwi_pro_monthly' },
    yearly: { amountMinor: 11_999, currency: 'USD', productId: 'kiwi_pro_yearly' },
    features: [
      'Everything in Plus',
      'MCP: connect your own AI',
      'Unlimited personalised reports',
      'Skill export and scheduling',
    ],
  },
];

/**
 * The founding-member year.
 *
 * Priced below the standard year and sold before the product has earned the
 * standard price. It buys the thing a pre-launch product most needs, which is
 * users who will tell you what is wrong with it.
 *
 * It is a *price*, not a plan: it grants Plus. Anyone holding it keeps it at
 * renewal — a founding price that quietly becomes the standard price on the
 * second year is not a founding price, it is an introductory offer with a
 * misleading name, and the people it annoys are the earliest supporters.
 */
export const FOUNDING_YEAR: Price = {
  amountMinor: 4_499,
  currency: 'USD',
  productId: 'kiwi_plus_yearly_founding',
};

export function planById(id: PlanId): Plan {
  const found = PLANS.find((plan) => plan.id === id);
  if (found === undefined) throw new Error(`No such plan: ${id}`);
  return found;
}

export function priceOf(id: PlanId, period: BillingPeriod): Price | null {
  const plan = planById(id);
  return (period === 'monthly' ? plan.monthly : plan.yearly) ?? null;
}

/** Every product identifier Kiwi sells, for configuring the store. */
export function productIds(): readonly string[] {
  const fromPlans = PLANS.flatMap((plan) =>
    [plan.monthly?.productId, plan.yearly?.productId].filter(
      (id): id is string => id !== undefined,
    ),
  );
  return [...fromPlans, FOUNDING_YEAR.productId];
}

/**
 * What a year saves against paying monthly, as a whole percentage.
 *
 * Computed, never typed into the marketing copy. A discount written by hand
 * beside a price that later changes is how a page ends up claiming a saving
 * the checkout does not give.
 */
export function yearlySavingPercent(id: PlanId): number | null {
  const monthly = priceOf(id, 'monthly');
  const yearly = priceOf(id, 'yearly');
  if (monthly === null || yearly === null) return null;
  const twelve = monthly.amountMinor * 12;
  if (twelve === 0) return null;
  return Math.round(((twelve - yearly.amountMinor) / twelve) * 100);
}
