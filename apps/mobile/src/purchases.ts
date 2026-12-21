/**
 * Buying a subscription.
 *
 * RevenueCat's SDK sits in front of StoreKit and gives us the one thing worth
 * paying for: a receipt that has been validated somewhere other than on the
 * phone. The app learns what was bought so it can stop showing a paywall; the
 * *server* learns it from RevenueCat's webhook, never from here, because a
 * client that reports its own plan is a client that can report `pro`.
 *
 * So after a purchase this module does not tell the API anything. It asks the
 * API to tell *it* — the entitlement the API returns is the one that will be
 * enforced, so if the two ever disagree, the app shows the truth rather than
 * the optimistic version.
 *
 * With no key configured every function here reports "not configured" instead
 * of throwing. That is the state the repository ships in, and a paywall that
 * crashes the settings screen on a build without a key would be worse than
 * one that politely says it cannot sell anything yet.
 */

import Purchases, { LOG_LEVEL, type PurchasesPackage } from 'react-native-purchases';
import { Platform } from 'react-native';

/**
 * Set at build time by EAS, per the placeholders in eas.json.
 *
 * It is a *public* SDK key — RevenueCat issues separate secret keys for
 * server use, and those never reach a client. Shipping this one in the bundle
 * is how the SDK is meant to be used.
 */
const API_KEY = process.env['EXPO_PUBLIC_REVENUECAT_IOS_KEY'] ?? '';

export const purchasesConfigured = API_KEY !== '' && Platform.OS === 'ios';

let started = false;

/**
 * Starts the SDK, once, with the signed-in user's id.
 *
 * The id matters: it is what ties a purchase to an account, and it is what
 * the webhook sends back as `app_user_id`. Letting RevenueCat generate an
 * anonymous one instead means a subscription that cannot be restored after a
 * reinstall, which is a refund request and a bad review.
 */
export async function startPurchases(userId: string): Promise<boolean> {
  if (!purchasesConfigured) return false;
  if (started) {
    await Purchases.logIn(userId);
    return true;
  }
  Purchases.setLogLevel(__DEV__ ? LOG_LEVEL.DEBUG : LOG_LEVEL.ERROR);
  await Purchases.configure({ apiKey: API_KEY, appUserID: userId });
  started = true;
  return true;
}

export interface Offer {
  readonly id: string;
  readonly productId: string;
  /** Already formatted by the store, in the user's own currency. */
  readonly priceText: string;
  readonly period: 'monthly' | 'yearly' | 'other';
  readonly raw: PurchasesPackage;
}

function periodOf(entry: PurchasesPackage): Offer['period'] {
  const identifier = entry.product.identifier.toLowerCase();
  if (identifier.includes('year') || identifier.includes('annual')) return 'yearly';
  if (identifier.includes('month')) return 'monthly';
  return 'other';
}

/**
 * What the store will actually sell, at the prices it will charge.
 *
 * The figures in @kiwi/pricing are what Kiwi *asks* for, in USD. What a
 * person pays is set by App Store Connect in their own currency, with their
 * own tax and rounding — ¥1,200 rather than "$7.99 converted". Showing a
 * converted dollar price beside a checkout that charges something else is how
 * an app ends up accused of hiding the price.
 */
export async function loadOffers(): Promise<Offer[]> {
  if (!purchasesConfigured) return [];
  const offerings = await Purchases.getOfferings();
  const current = offerings.current;
  if (current === null) return [];
  return current.availablePackages.map((entry) => ({
    id: entry.identifier,
    productId: entry.product.identifier,
    priceText: entry.product.priceString,
    period: periodOf(entry),
    raw: entry,
  }));
}

export class PurchaseCancelled extends Error {
  constructor() {
    super('The purchase sheet was dismissed.');
    this.name = 'PurchaseCancelled';
  }
}

/**
 * Buys one.
 *
 * A cancellation is not an error to report: the user closed a sheet, which is
 * an ordinary thing to do, and an alert saying "purchase failed" after it is
 * both wrong and alarming.
 */
export async function buy(offer: Offer): Promise<void> {
  if (!purchasesConfigured) throw new Error('No RevenueCat key is configured in this build.');
  try {
    await Purchases.purchasePackage(offer.raw);
  } catch (cause) {
    const error = cause as { userCancelled?: boolean };
    if (error.userCancelled === true) throw new PurchaseCancelled();
    throw cause;
  }
}

/**
 * Restores a subscription on a new device.
 *
 * Apple requires this to exist wherever something is sold, and so does
 * anybody who has ever changed phones. It is a separate button because the
 * App Store will not restore silently.
 */
export async function restore(): Promise<void> {
  if (!purchasesConfigured) throw new Error('No RevenueCat key is configured in this build.');
  await Purchases.restorePurchases();
}
