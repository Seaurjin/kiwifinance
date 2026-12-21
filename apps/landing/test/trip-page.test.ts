/**
 * The page behind a shared trip link.
 *
 * The two things worth holding: the token never reaches the markup, and the
 * page says nothing about *why* a card is unavailable.
 */

import { describe, expect, it } from 'vitest';
import { TOKEN_PATTERN, tripHtml } from '../src/trip.ts';
import { PAGES } from '../src/pages.ts';

const html = tripHtml({ apiUrl: 'https://api.example.test' });

describe('the trip page', () => {
  it('keeps itself out of search results', () => {
    // These URLs are sent to a handful of people on purpose.
    expect(html).toContain('name="robots" content="noindex, nofollow"');
  });

  it('is not one of the site pages, so it is in neither sitemap nor footer', () => {
    expect(PAGES.map((page) => page.path)).not.toContain('t');
  });

  it('renders the card as an image from the API, not as markup of its own', () => {
    // The redaction lives on the server. A page that rebuilt the report from
    // JSON would be a second place for it to be got wrong.
    expect(html).toContain("'/api/shared/trip/'");
    expect(html).toContain("'.svg'");
  });

  it('reads the token from the query and never puts it in the markup', () => {
    expect(html).toContain("get('c')");
    expect(html).toContain('encodeURIComponent(token)');
  });

  it('checks the token shape the API issues before asking for anything', () => {
    expect(TOKEN_PATTERN.test('a'.repeat(32))).toBe(true);
    expect(TOKEN_PATTERN.test('a'.repeat(31))).toBe(false);
    expect(TOKEN_PATTERN.test('a'.repeat(33))).toBe(false);
    expect(TOKEN_PATTERN.test('../../etc/passwd')).toBe(false);
    expect(TOKEN_PATTERN.test('')).toBe(false);
    expect(html).toContain(TOKEN_PATTERN.toString());
  });

  it('does not say whether a missing card was withdrawn or never existed', () => {
    expect(html).toContain('This card is not available.');
    expect(html.toLowerCase()).not.toContain('withdrawn');
    expect(html.toLowerCase()).not.toContain('revoked');
    expect(html.toLowerCase()).not.toContain('expired');
  });

  it('tells a stranger what they are looking at and what it does not contain', () => {
    expect(html).toContain('no transactions');
    expect(html).toContain('no account behind it');
  });

  it('works against the same origin when no API url is configured', () => {
    expect(tripHtml()).toContain('var api = ""');
  });
});
