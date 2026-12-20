/**
 * What search engines read.
 *
 * Everything here is generated from `PAGES`, so there is no second list to
 * forget to update. The whole failure mode of technical SEO is silence: a
 * missing sitemap entry, a canonical pointing at a host that does not resolve,
 * or structured data that no longer matches the page all look exactly like
 * working — the only symptom is traffic that never arrives.
 *
 * These are pure functions over the page list, which is why they have tests.
 * The Vite plugin in vite.config.ts only writes what they return.
 */

import { BRAND } from '@kiwi/brand';
import { PAGES, SITE_URL, urlOf, type Page } from './pages.ts';

const escapeXml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character] ??
      character,
  );

export const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ??
      character,
  );

/**
 * robots.txt.
 *
 * Everything is allowed: there is nothing here to hide, and a stray Disallow
 * is the single cheapest way to make a site invisible. The sitemap line is the
 * only part that does work — it is how a crawler finds the segment pages
 * without following a link to each.
 */
export function robotsTxt(siteUrl: string = SITE_URL): string {
  return `# ${BRAND.name}
User-agent: *
Allow: /

Sitemap: ${siteUrl}/sitemap.xml
`;
}

/** The sitemap, from the same list the pages are built from. */
export function sitemapXml(
  options: { pages?: readonly Page[]; lastModified: string } = { lastModified: '' },
): string {
  const pages = options.pages ?? PAGES;
  const lastmod = options.lastModified;

  const entries = pages
    .map((page) =>
      [
        '  <url>',
        `    <loc>${escapeXml(urlOf(page))}</loc>`,
        lastmod === '' ? null : `    <lastmod>${escapeXml(lastmod)}</lastmod>`,
        `    <priority>${escapeXml(page.priority)}</priority>`,
        '  </url>',
      ]
        .filter((line) => line !== null)
        .join('\n'),
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}
</urlset>
`;
}

/**
 * The structured data for a page.
 *
 * Three types, and no more: an Organization so the brand can be resolved, a
 * SoftwareApplication because that is what this is, and a FAQPage built from
 * the page's own questions. Marking up a FAQ that is not on the page is a
 * manual action waiting to happen, so these come from the same `faq` array the
 * HTML renders.
 */
export function jsonLd(page: Page, siteUrl: string = SITE_URL): object[] {
  const organization = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: BRAND.name,
    url: `${siteUrl}/`,
  };

  const application = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: BRAND.name,
    applicationCategory: 'FinanceApplication',
    operatingSystem: 'iOS, Web',
    description: page.description,
    url: urlOf(page),
    // No aggregateRating and no price: there are no ratings and nothing is on
    // sale yet. Inventing either is the kind of structured data that gets a
    // site a manual action rather than a rich result.
  };

  const faq =
    page.faq.length === 0
      ? []
      : [
          {
            '@context': 'https://schema.org',
            '@type': 'FAQPage',
            mainEntity: page.faq.map((entry) => ({
              '@type': 'Question',
              name: entry.question,
              acceptedAnswer: { '@type': 'Answer', text: entry.answer },
            })),
          },
        ];

  return [organization, application, ...faq];
}

/** The other pages, for the footer: every page reachable from every page. */
function navigation(current: Page, pages: readonly Page[]): string {
  const links = pages
    .filter((page) => page.path !== current.path)
    .map(
      (page) =>
        `<a href="${escapeHtml(page.path === '' ? '/' : `/${page.path}/`)}">${escapeHtml(page.navLabel)}</a>`,
    )
    .join('\n        ');

  return links === '' ? '' : `<nav class="elsewhere">\n        ${links}\n      </nav>`;
}

export interface RenderOptions {
  /** Hashed asset paths from the build, so a page shares the entry's CSS. */
  readonly stylesheets: readonly string[];
  readonly scripts: readonly string[];
  readonly siteUrl?: string;
  readonly pages?: readonly Page[];
}

/**
 * A segment page as static HTML.
 *
 * Rendered at build time rather than in the browser, because the whole purpose
 * of these pages is to be read by something that may not run the script. The
 * waitlist form is still interactive — the same script the home page uses
 * picks it up — but the words are in the markup either way.
 */
export function renderPageHtml(page: Page, options: RenderOptions): string {
  const siteUrl = options.siteUrl ?? SITE_URL;
  const pages = options.pages ?? PAGES;

  const sections = page.sections
    .map(
      (section) => `
      <section>
        <h2>${escapeHtml(section.heading)}</h2>
        ${section.body.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('\n        ')}
      </section>`,
    )
    .join('');

  const faq =
    page.faq.length === 0
      ? ''
      : `
      <section class="faq">
        <h2>Questions</h2>
        ${page.faq
          .map(
            (entry) => `<details>
          <summary>${escapeHtml(entry.question)}</summary>
          <p>${escapeHtml(entry.answer)}</p>
        </details>`,
          )
          .join('\n        ')}
      </section>`;

  const schema = jsonLd(page, siteUrl)
    .map(
      (object) =>
        // `</script>` inside a JSON string would end the block early; escaping
        // the slash is the standard way out and stays valid JSON.
        `<script type="application/ld+json">${JSON.stringify(object).replace(/</g, '\\u003c')}</script>`,
    )
    .join('\n    ');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>${escapeHtml(page.title)}</title>
    <meta name="description" content="${escapeHtml(page.description)}" />
    <link rel="canonical" href="${escapeHtml(urlOf(page))}" />
    <meta property="og:title" content="${escapeHtml(page.title)}" />
    <meta property="og:description" content="${escapeHtml(page.description)}" />
    <meta property="og:type" content="website" />
    <meta property="og:url" content="${escapeHtml(urlOf(page))}" />
    <meta name="twitter:card" content="summary" />
    ${options.stylesheets.map((href) => `<link rel="stylesheet" href="${escapeHtml(href)}" />`).join('\n    ')}
    ${schema}
  </head>
  <body>
    <main id="root" class="prose">
      <header class="hero">
        <p class="eyebrow"><a href="/">${escapeHtml(BRAND.name)}</a></p>
        <h1>${page.h1}</h1>
        <p class="lede">${escapeHtml(page.intro)}</p>
      </header>
      ${sections}
      ${faq}
      <section class="join-here">
        <h2>Join the waitlist</h2>
        <form id="join" novalidate>
          <input
            id="email"
            type="email"
            inputmode="email"
            autocomplete="email"
            placeholder="you@example.com"
            aria-label="Email address"
            required
          />
          <button type="submit" id="submit">Join the waitlist</button>
        </form>
        <p class="fine" id="status">No spam, one email when it opens.</p>
      </section>
      <footer>
        ${navigation(page, pages)}
        <p>${escapeHtml(BRAND.name)} · iOS and web · built in the open</p>
      </footer>
    </main>
    ${options.scripts.map((src) => `<script type="module" src="${escapeHtml(src)}"></script>`).join('\n    ')}
  </body>
</html>
`;
}
