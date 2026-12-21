/**
 * Reading what the store says, without trusting the client to say it.
 *
 * The app knows its own entitlement — RevenueCat's SDK tells it — and the app
 * is the last thing that should be believed about it. A client that reports
 * its own plan is a client that can report `pro`, and the MCP surface makes
 * that worth someone's afternoon. So the server learns about a purchase from
 * RevenueCat's webhook, and the webhook is authenticated.
 *
 * Nothing here talks to RevenueCat. It parses what RevenueCat sends and maps
 * the entitlement identifiers to plans — which is all the server needs, and
 * keeps this package free of an SDK, a key and a network call.
 */

import type { PlanId } from './plans.ts';
import { NO_SUBSCRIPTION, type Subscription } from './entitlement.ts';

/**
 * The entitlement identifiers as configured in RevenueCat.
 *
 * These are the names in the RevenueCat dashboard, not product identifiers:
 * several products (monthly, yearly, founding) grant one entitlement, which
 * is the whole point of the indirection and the reason a price change does
 * not need a server deploy.
 */
export const ENTITLEMENT_IDS: Readonly<Record<string, PlanId>> = {
  plus: 'plus',
  pro: 'pro',
};

/** Events that change what someone may do. Others are logged and ignored. */
const MEANINGFUL = new Set([
  'INITIAL_PURCHASE',
  'RENEWAL',
  'PRODUCT_CHANGE',
  'TRANSFER',
  'UNCANCELLATION',
  'CANCELLATION',
  'EXPIRATION',
  'SUBSCRIPTION_PAUSED',
  'BILLING_ISSUE',
]);

export interface WebhookEvent {
  readonly type: string;
  /** The app user id — for Kiwi, the Supabase user id. */
  readonly appUserId: string;
  readonly entitlementIds: readonly string[];
  readonly expiresAtMs: number | null;
  readonly isTrial: boolean;
  readonly inGracePeriod: boolean;
}

/**
 * Pulls the fields that matter out of a webhook body.
 *
 * Deliberately tolerant about shape and strict about types: the body comes
 * from someone else's service, which may add fields, and a parse that throws
 * on an unknown key would break on their next release. Anything missing or of
 * the wrong type is treated as absent rather than coerced.
 */
export function parseWebhook(body: unknown): WebhookEvent | null {
  if (typeof body !== 'object' || body === null) return null;
  const event = (body as { event?: unknown }).event;
  if (typeof event !== 'object' || event === null) return null;

  const record = event as Record<string, unknown>;
  const type = typeof record['type'] === 'string' ? record['type'] : '';
  const appUserId =
    typeof record['app_user_id'] === 'string' ? record['app_user_id'] : '';
  if (type === '' || appUserId === '') return null;

  const rawIds = record['entitlement_ids'];
  const entitlementIds = Array.isArray(rawIds)
    ? rawIds.filter((id): id is string => typeof id === 'string')
    : typeof record['entitlement_id'] === 'string'
      ? [record['entitlement_id']]
      : [];

  const expires = record['expiration_at_ms'];
  const periodType = record['period_type'];

  return {
    type,
    appUserId,
    entitlementIds,
    expiresAtMs: typeof expires === 'number' && Number.isFinite(expires) ? expires : null,
    isTrial: periodType === 'TRIAL',
    inGracePeriod: type === 'BILLING_ISSUE',
  };
}

export function isMeaningful(event: WebhookEvent): boolean {
  return MEANINGFUL.has(event.type);
}

/**
 * The best plan among the entitlements granted.
 *
 * Someone can hold both while switching plans mid-period, and the answer has
 * to be the better of the two: charging for Pro and serving Plus for a few
 * days is the version of this bug that reaches a refund request.
 */
export function planFromEntitlements(ids: readonly string[]): PlanId {
  let plan: PlanId = 'free';
  for (const id of ids) {
    const mapped = ENTITLEMENT_IDS[id.toLowerCase()];
    if (mapped === 'pro') return 'pro';
    if (mapped === 'plus') plan = 'plus';
  }
  return plan;
}

/**
 * Turns an event into the subscription to store.
 *
 * An expiry in the past means the row records a lapse rather than a plan, so
 * the plan is kept and the expiry with it: `entitlementOf` then reports
 * `lapsed`, which is what lets the app offer to resubscribe instead of
 * pretending the user was never a customer.
 */
export function subscriptionFrom(
  event: WebhookEvent,
  existing: Subscription = NO_SUBSCRIPTION,
): Subscription {
  const plan = planFromEntitlements(event.entitlementIds);
  const expiresAt = event.expiresAtMs === null ? null : new Date(event.expiresAtMs).toISOString();

  if (plan === 'free') {
    // No entitlement left: keep what they had so the lapse is legible, and
    // let the expiry decide whether anything is still in force.
    return {
      plan: existing.plan === 'free' ? 'free' : existing.plan,
      expiresAt: expiresAt ?? existing.expiresAt,
      trialEndsAt: existing.trialEndsAt,
    };
  }

  return {
    plan,
    expiresAt,
    // A store trial and an app-side trial are the same thing to the user, so
    // whichever ends later is the one that counts.
    trialEndsAt: event.isTrial ? (expiresAt ?? existing.trialEndsAt) : existing.trialEndsAt,
    ...(event.inGracePeriod ? { inGracePeriod: true } : {}),
  };
}
