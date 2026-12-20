/**
 * What a crawler reads.
 *
 * Every failure in this area is silent. A page missing from the sitemap, a
 * canonical pointing at a host that does not resolve, a namespace with a typo
 * in it, structured data that claims a FAQ the page does not show — none of
 * them error, none of them warn, and the only symptom is traffic that never
 * arrives. So they are pinned here instead.
 */

import { describe, expect, it } from 'vitest';
import { jsonLd, renderPageHtml, robotsTxt, sitemapXml } from '../src/discovery.ts';
import { PAGES, urlOf, type Page } from '../src/pages.ts';

const render = (page: Page): string =>
  renderPageHtml(page, { stylesheets: ['/assets/x.css'], scripts: ['/assets/x.js'] });

describe('robots.txt', () => {
  it('allows everything and points at the sitemap', () => {
    const robots = robotsTxt('https://example.test');
    expect(robots).toContain('Allow: /');
    expect(robots).not.toMatch(/^Disallow: \/$/m);
    expect(robots).toContain('Sitemap: https://example.test/sitemap.xml');
  });
});

describe('the sitemap', () => {
  it('uses the namespace search engines actually check', () => {
    // sitemaps.org, plural. The singular is a real URL-shaped string that
    // silently invalidates the document.
    expect(sitemapXml({ lastModified: '2026-12-20' })).toContain(
      'http://www.sitemaps.org/schemas/sitemap/0.9',
    );
  });

  it('lists every page, and nothing that is not a page', () => {
    const xml = sitemapXml({ lastModified: '2026-12-20' });
    const listed = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);

    expect(listed).toEqual(PAGES.map((page) => urlOf(page)));
  });

  it('ends every URL in a slash, as the canonical tags do', () => {
    const xml = sitemapXml({ lastModified: '2026-12-20' });
    for (const [, loc] of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      expect(loc).toMatch(/\/$/);
    }
  });
});

describe('structured data', () => {
  it('claims no rating and no price, because there are none', () => {
    // Inventing either is what earns a manual action rather than a rich result.
    const serialised = JSON.stringify(jsonLd(PAGES[1]!));
    expect(serialised).not.toContain('aggregateRating');
    expect(serialised).not.toContain('offers');
  });

  it('marks up only the questions the page shows', () => {
    const page = PAGES[1]!;
    const faqSchema = jsonLd(page).find(
      (object) => (object as { '@type': string })['@type'] === 'FAQPage',
    ) as { mainEntity: { name: string }[] } | undefined;

    expect(faqSchema?.mainEntity.map((entry) => entry.name)).toEqual(
      page.faq.map((entry) => entry.question),
    );
  });

  it('cannot break out of its own script tag', () => {
    const hostile: Page = {
      ...PAGES[1]!,
      faq: [{ question: '</script><script>alert(1)</script>', answer: 'no' }],
    };

    const html = render(hostile);

    // Both the JSON-LD block and the rendered FAQ have to hold.
    expect(html).not.toContain('</script><script>alert(1)');
    expect(html).toContain('\\u003c/script');
  });
});

describe('a rendered segment page', () => {
  it('carries its words in the markup, not just in the script', () => {
    const page = PAGES[1]!;
    const html = render(page);

    expect(html).toContain(page.intro);
    for (const section of page.sections) expect(html).toContain(section.heading);
    for (const entry of page.faq) expect(html).toContain(entry.question);
  });

  it('declares itself canonical at its own URL', () => {
    const page = PAGES[2]!;
    expect(render(page)).toContain(`<link rel="canonical" href="${urlOf(page)}" />`);
  });

  it('links to every other page, and not to itself', () => {
    const page = PAGES[2]!;
    const html = render(page);

    for (const other of PAGES) {
      const href = other.path === '' ? '/' : `/${other.path}/`;
      if (other.path === page.path) expect(html).not.toContain(`href="${href}"`);
      else expect(html).toContain(`href="${href}"`);
    }
  });

  it('carries the waitlist form, so the page can convert where it landed', () => {
    const html = render(PAGES[3]!);
    expect(html).toContain('id="join"');
    expect(html).toContain('id="email"');
  });

  it('escapes a description into the meta tag rather than closing it', () => {
    const hostile: Page = { ...PAGES[1]!, description: 'a " onload="alert(1)' };
    const html = render(hostile);
    expect(html).toContain('a &quot; onload=&quot;alert(1)');
  });
});

describe('the page list itself', () => {
  it('has exactly one home page, first', () => {
    expect(PAGES.filter((page) => page.path === '')).toHaveLength(1);
    expect(PAGES[0]?.path).toBe('');
  });

  it('gives every page a unique path', () => {
    expect(new Set(PAGES.map((page) => page.path)).size).toBe(PAGES.length);
  });

  it('gives every page a description search results can show whole', () => {
    for (const page of PAGES) {
      expect(page.description.length).toBeGreaterThan(70);
      // Google truncates around 160; longer is not an error, just wasted.
      expect(page.description.length).toBeLessThanOrEqual(200);
    }
  });

  it('uses a path with no uppercase, spaces or extension', () => {
    for (const page of PAGES.slice(1)) expect(page.path).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });
});
