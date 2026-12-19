import { BRAND, appGroup, bundleIdPrefix, deepLink, extensionBundleId, mcpServerName } from '@kiwi/brand';
import { describe, expect, it } from 'vitest';

describe('the brand config', () => {
  it('derives every id from the bundle id, so a rename cannot half-apply', () => {
    // Written against the config rather than against today's value: a test
    // that hard-codes the name would fail the rename it is here to protect.
    expect(BRAND.bundleId.startsWith(`${bundleIdPrefix}.`)).toBe(true);
    expect(bundleIdPrefix.split('.')).toHaveLength(BRAND.bundleId.split('.').length - 1);
    expect(appGroup).toBe(`group.${BRAND.bundleId}`);
    expect(extensionBundleId('share')).toBe(`${BRAND.bundleId}.share`);
    expect(extensionBundleId('widget')).toBe(`${BRAND.bundleId}.widget`);
  });

  it('builds deep links from the scheme, with or without a leading slash', () => {
    expect(deepLink('capture')).toBe(`${BRAND.urlScheme}://capture`);
    expect(deepLink('/capture')).toBe(`${BRAND.urlScheme}://capture`);
  });

  it('names the MCP server after the slug, not the display name', () => {
    // A connecting client uses this as an id; spaces and capitals belong in
    // the display name only.
    expect(mcpServerName).toBe(BRAND.slug);
    expect(mcpServerName).toMatch(/^[a-z0-9-]+$/);
  });
});
