/**
 * The product's name, in one place.
 *
 * Every surface that shows the name to a person — the iOS display name, the
 * bundle id, the URL scheme, the browser tab, the MCP server a user's own AI
 * connects to — reads it from here. `brand.json` is deliberately plain JSON
 * rather than TypeScript, because Expo's config and other non-TypeScript
 * tooling has to read the same file: one source, no copies to drift.
 *
 * Renaming the product is an edit to `brand.json`. Nothing else should need
 * to change, and `no-hard-coded-name.test.ts` is what keeps that true.
 */

import brand from '../brand.json' with { type: 'json' };

export interface Brand {
  /** The full name, as shown to a person. */
  readonly name: string;
  /** For tight spaces — a widget title, a share sheet. */
  readonly shortName: string;
  /** Lowercase, hyphenated: package names, the MCP server id, URLs. */
  readonly slug: string;
  /** The iOS app's bundle identifier. Extensions are derived from it. */
  readonly bundleId: string;
  /** Deep links: `kiwi://capture`. */
  readonly urlScheme: string;
  readonly domain: string;
  readonly tagline: string;
}

export const BRAND: Brand = brand;

/** `app.kiwi.finance` → `app.kiwi`. What an extension's id is built on. */
export const bundleIdPrefix: string = BRAND.bundleId.split('.').slice(0, -1).join('.');

/**
 * The App Group the iOS app and its extensions share. It has to be the same
 * string in the entitlements of every target, so it is derived rather than
 * typed out four times.
 */
export const appGroup = `group.${BRAND.bundleId}`;

/** `share` → `app.kiwi.finance.share`. */
export function extensionBundleId(kind: string): string {
  return `${BRAND.bundleId}.${kind}`;
}

/** The browser tab. */
export const webTitle: string = BRAND.name;

/** What a connecting AI sees when it lists the MCP server. */
export const mcpServerName: string = BRAND.slug;

/** `kiwi://capture` — the widget's tap target and the share sheet's return. */
export function deepLink(path: string): string {
  return `${BRAND.urlScheme}://${path.replace(/^\/+/, '')}`;
}
