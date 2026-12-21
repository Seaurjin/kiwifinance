/**
 * Buying a subscription on the web, without a Stripe SDK or a secret key.
 *
 * The iPhone app has to sell through Apple; the web does not, and selling on
 * the web is how somebody who found the landing page pays before they have
 * installed anything. It is also the only route for a person on Android or a
 * desktop, which is most of the people a search result reaches.
 *
 * **Payment Links rather than the Checkout API.** A Payment Link is a URL
 * created once in the Stripe dashboard; sending somebody to it with
 * `?client_reference_id=<user>` appended is the whole integration. No secret
 * API key is stored, no SDK is installed, no network call is made from this
 * service to Stripe, and the one credential that exists is the webhook
 * signing secret. Creating Checkout Sessions server-side would buy
 * per-purchase control that nothing here needs, at the cost of a key that can
 * move money.
 *
 * **Nothing in this file talks to Stripe.** It reads what Stripe sends and
 * maps it onto the same `Subscription` that RevenueCat's events produce, so
 * both stores land in one server-side entitlement check and neither can grant
 * a plan the other does not know about. Signature verification needs
 * `node:crypto` and therefore lives in `./stripe-verify.ts`, which the mobile
 * app never imports.
 */

import type { PlanId } from './plans.ts';
import { NO_SUBSCRIPTION, type Subscription } from './entitlement.ts';

export type Cadence = 'monthly' | 'yearly';

/**
 * Which Payment Link and which price belongs to which plan.
 *
 * Both come from the environment because both are created in a dashboard that
 * does not exist yet, and because they differ between test mode and live
 * mode. A missing entry means that plan cannot be bought on the web, which is
 * the correct behaviour for an unconfigured service and is what the
 * repository ships with.
 */
export interface StripeConfig {
  /** `plus-monthly` → `https://buy.stripe.com/...` */
  readonly links: Readonly<Record<string, string>>;
  /** `price_1234` → `plus`. Price ids, not product ids. */
  readonly plans: Readonly<Record<string, PlanId>>;
}

export const EMPTY_STRIPE_CONFIG: StripeConfig = { links: {}, plans: {} };

const PLAN_KEYS: readonly { plan: PlanId; cadence: Cadence; env: string }[] = [
  { plan: 'plus', cadence: 'monthly', env: 'PLUS_MONTHLY' },
  { plan: 'plus', cadence: 'yearly', env: 'PLUS_YEARLY' },
  { plan: 'pro', cadence: 'monthly', env: 'PRO_MONTHLY' },
  { plan: 'pro', cadence: 'yearly', env: 'PRO_YEARLY' },
];

/**
 * The configuration, read from the environment.
 *
 * `STRIPE_LINK_PLUS_MONTHLY` is the Payment Link URL; `STRIPE_PRICE_PLUS_MONTHLY`
 * is the price id that will come back on the webhook. They are separate
 * because a link can be recreated without the price changing and a price can
 * be swapped behind a link.
 */
export function stripeConfigFromEnv(env: NodeJS.ProcessEnv = process.env): StripeConfig {
  const links: Record<string, string> = {};
  const plans: Record<string, PlanId> = {};

  for (const entry of PLAN_KEYS) {
    const link = env[`STRIPE_LINK_${entry.env}`];
    const price = env[`STRIPE_PRICE_${entry.env}`];
    if (typeof link === 'string' && link.startsWith('https://')) {
      links[`${entry.plan}-${entry.cadence}`] = link;
    }
    if (typeof price === 'string' && price !== '') plans[price] = entry.plan;
  }

  return { links, plans };
}

/**
 * Where to send somebody who wants to buy this plan on the web.
 *
 * `client_reference_id` is how the purchase finds its way back to an account:
 * Stripe copies it onto the Checkout Session and sends it on the webhook, and
 * it is the only thing in this flow that ties a payment to a user. It is the
 * account id and nothing else — no email, no name — because it ends up in a
 * URL, in a third party's dashboard, and in their logs.
 *
 * Returns null when that plan has no link configured, which the route reports
 * rather than redirecting somebody to a 404 on Stripe's domain.
 */
export function checkoutUrl(
  config: StripeConfig,
  plan: PlanId,
  cadence: Cadence,
  userId: string,
): string | null {
  const link = config.links[`${plan}-${cadence}`];
  if (link === undefined) return null;

  const url = new URL(link);
  url.searchParams.set('client_reference_id', userId);
  return url.toString();
}

/** What is on offer on the web right now, for the client to render. */
export function webPlansAvailable(config: StripeConfig): readonly string[] {
  return Object.keys(config.links).sort();
}

// ---------------------------------------------------------------------------
// Webhook events
// ---------------------------------------------------------------------------

export type StripeEventKind =
  | 'checkout-completed'
  | 'subscription-changed'
  | 'subscription-ended'
  | 'other';

export interface StripeEvent {
  readonly id: string;
  readonly type: string;
  readonly kind: StripeEventKind;
  /** Stripe's customer id. Present on everything this service acts on. */
  readonly customerId: string | null;
  /** The account id, on a completed checkout only. */
  readonly userId: string | null;
  /** The price id, on a subscription event. */
  readonly priceId: string | null;
  /** When the paid period ends, in seconds since the epoch. */
  readonly periodEndSeconds: number | null;
  /** Stripe's own word for the state: active, past_due, canceled, … */
  readonly status: string | null;
}

const ENDED = new Set(['canceled', 'incomplete_expired', 'unpaid']);
/** Stripe is retrying the card. The person keeps their plan meanwhile. */
const GRACE = new Set(['past_due']);

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * The fields that matter, out of an event shaped by somebody else.
 *
 * Tolerant about shape and strict about types, for the same reason the
 * RevenueCat parser is: Stripe adds fields, and a parser that throws on an
 * unknown key breaks on their next API version rather than on ours.
 *
 * A customer id arrives either as a string or as an expanded object; both are
 * read, because which one you get depends on dashboard settings nobody here
 * controls.
 */
export function parseStripeEvent(body: unknown): StripeEvent | null {
  if (typeof body !== 'object' || body === null) return null;
  const envelope = body as Record<string, unknown>;

  const type = text(envelope['type']);
  const id = text(envelope['id']);
  if (type === null || id === null) return null;

  const data = envelope['data'];
  const object =
    typeof data === 'object' && data !== null
      ? ((data as Record<string, unknown>)['object'] as Record<string, unknown> | undefined)
      : undefined;
  if (object === undefined || object === null) return null;

  const rawCustomer = object['customer'];
  const customerId =
    text(rawCustomer) ??
    (typeof rawCustomer === 'object' && rawCustomer !== null
      ? text((rawCustomer as Record<string, unknown>)['id'])
      : null);

  const kind: StripeEventKind =
    type === 'checkout.session.completed'
      ? 'checkout-completed'
      : type === 'customer.subscription.deleted'
        ? 'subscription-ended'
        : type.startsWith('customer.subscription.')
          ? 'subscription-changed'
          : 'other';

  return {
    id,
    type,
    kind,
    customerId,
    userId: kind === 'checkout-completed' ? text(object['client_reference_id']) : null,
    priceId: priceIdOf(object),
    periodEndSeconds: numberOf(object['current_period_end']),
    status: text(object['status']),
  };
}

function numberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * The price on a subscription.
 *
 * Stripe puts it under `items.data[0].price.id`, and a subscription can hold
 * more than one item. Only the first is read: this product sells one plan at
 * a time, and reading further would be inventing a case that cannot arise
 * from any link configured here.
 */
function priceIdOf(object: Record<string, unknown>): string | null {
  const items = object['items'];
  if (typeof items !== 'object' || items === null) return null;
  const data = (items as Record<string, unknown>)['data'];
  if (!Array.isArray(data) || data.length === 0) return null;
  const first = data[0] as Record<string, unknown> | undefined;
  if (first === undefined) return null;
  const price = first['price'];
  if (typeof price !== 'object' || price === null) return null;
  return text((price as Record<string, unknown>)['id']);
}

/** Events worth acting on. Everything else is acknowledged and dropped. */
export function isMeaningfulStripeEvent(event: StripeEvent): boolean {
  return event.kind !== 'other';
}

/**
 * Turns a subscription event into the row to store.
 *
 * The same shape RevenueCat's events produce, on purpose: one subscription
 * per account, one entitlement check, and no way for the web and the App
 * Store to disagree about what somebody bought.
 *
 * A plan that is not in the configured price map resolves to `free` and the
 * existing plan is kept — a price id this service has never heard of means
 * the configuration is behind the dashboard, and quietly downgrading a paying
 * customer on the strength of that is the wrong way to be wrong.
 */
export function subscriptionFromStripe(
  event: StripeEvent,
  config: StripeConfig,
  existing: Subscription = NO_SUBSCRIPTION,
): Subscription {
  const expiresAt =
    event.periodEndSeconds === null
      ? existing.expiresAt
      : new Date(event.periodEndSeconds * 1000).toISOString();

  if (event.kind === 'subscription-ended' || (event.status !== null && ENDED.has(event.status))) {
    // Keep the plan and let the expiry decide. `entitlementOf` then reports a
    // lapse rather than a stranger, which is what lets the app offer to
    // resubscribe instead of pretending they were never a customer.
    return {
      plan: existing.plan,
      expiresAt,
      trialEndsAt: existing.trialEndsAt,
    };
  }

  const plan: PlanId | undefined =
    event.priceId === null ? undefined : config.plans[event.priceId];

  if (plan === undefined) {
    return {
      plan: existing.plan,
      expiresAt,
      trialEndsAt: existing.trialEndsAt,
      ...(existing.inGracePeriod === true ? { inGracePeriod: true } : {}),
    };
  }

  return {
    plan,
    expiresAt,
    trialEndsAt: event.status === 'trialing' ? expiresAt : existing.trialEndsAt,
    ...(event.status !== null && GRACE.has(event.status) ? { inGracePeriod: true } : {}),
  };
}
