/**
 * The page behind the link in every message.
 *
 * It is tested at all because it is the one page whose failure is a legal
 * problem as well as a rude one, and because it is generated rather than
 * written — nothing else would notice if the build stopped emitting it.
 */

import { BRAND } from '@kiwi/brand';
import { describe, expect, it } from 'vitest';
import { unsubscribeHtml } from '../src/unsubscribe.ts';

describe('the unsubscribe page', () => {
  const html = unsubscribeHtml({ apiUrl: 'https://api.example.test' });

  it('asks search engines to stay away', () => {
    // Nobody should arrive here from a search result, and a crawler following
    // the link would be asking to be taken off a list it is not on.
    expect(html).toContain('name="robots" content="noindex, nofollow"');
  });

  it('acts on a click rather than on being opened', () => {
    // Mail clients prefetch links. A GET here would unsubscribe people who
    // never clicked anything.
    expect(html).toContain("method: 'POST'");
    expect(html).toContain("addEventListener('click'");
  });

  it('posts to the route that exists', () => {
    expect(html).toContain("'/api/waitlist/'");
    expect(html).toContain("'/unsubscribe'");
    expect(html).toContain('https://api.example.test');
  });

  it('encodes the code out of the query string instead of printing it', () => {
    // The code never reaches the markup, so a crafted link has nothing to
    // inject into.
    expect(html).toContain('encodeURIComponent(code');
    expect(html).toContain("get('code')");
  });

  it('refuses a code that is not shaped like one', () => {
    expect(html).toContain('/^[A-Z0-9]{4,16}$/');
  });

  it('says what happened when there is no code at all', () => {
    expect(html).toMatch(/missing its code/);
  });

  it('reads the product name from the brand config', () => {
    expect(html).toContain(BRAND.name);
  });

  it('works on the same origin when no API URL is given', () => {
    const same = unsubscribeHtml();
    expect(same).toContain('var api = ""');
  });

  it('links the build\'s own stylesheet', () => {
    const styled = unsubscribeHtml({ stylesheets: ['/assets/a-123.css'] });
    expect(styled).toContain('<link rel="stylesheet" href="/assets/a-123.css" />');
  });

  it('separates leaving the list from deleting an account', () => {
    // They are different things and people conflate them. Somebody who has an
    // account and unsubscribes here has not asked for their data to go.
    expect(html).toMatch(/Your account/);
  });
});
