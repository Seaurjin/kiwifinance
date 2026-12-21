import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { BRAND } from '../../packages/brand/src/index.ts';

/**
 * The landing site: one real entry, and the segment pages emitted beside it.
 *
 * The home page is one HTML file and one script — it has to load fast on a
 * phone, from a link somebody shared, and it has nothing to be a framework
 * about. The segment pages are generated at build time from the same `PAGES`
 * list, as static HTML, because something that does not run JavaScript is the
 * entire audience for them.
 *
 * Emitting them rather than keeping four more .html files in the repository
 * means the sitemap, the canonical tags, the structured data and the internal
 * links cannot drift apart from the pages: adding a page is one entry in one
 * array.
 */

/** Everything a crawler reads, written from the page list at build time. */
function discovery(): Plugin {
  return {
    name: 'kiwi-discovery',
    apply: 'build',

    async generateBundle(_options, bundle) {
      const { renderPageHtml, robotsTxt, sitemapXml } = await import('./src/discovery.ts');
      const { PAGES } = await import('./src/pages.ts');

      // The hashed asset names, taken from the bundle rather than guessed, so
      // a segment page loads the same stylesheet as the home page.
      const scripts: string[] = [];
      const stylesheets = new Set<string>();

      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk' || !chunk.isEntry) continue;
        scripts.push(`/${chunk.fileName}`);
        for (const css of chunk.viteMetadata?.importedCss ?? []) stylesheets.add(`/${css}`);
      }

      // A stylesheet that is only referenced from index.html, not imported by
      // the entry chunk, will not be in importedCss — catch it either way,
      // because a segment page with no styles is worse than a slow one.
      if (stylesheets.size === 0) {
        for (const [fileName, output] of Object.entries(bundle)) {
          if (output.type === 'asset' && fileName.endsWith('.css')) stylesheets.add(`/${fileName}`);
        }
      }

      const options = { scripts, stylesheets: [...stylesheets] };

      for (const page of PAGES) {
        // The home page is Vite's own entry; only the rest are emitted. Each
        // one is `<path>/index.html`, so the URL has no extension and ends in
        // a slash, which is what the canonical tag and the sitemap both say.
        if (page.path === '') continue;
        this.emitFile({
          type: 'asset',
          fileName: `${page.path}/index.html`,
          source: renderPageHtml(page, options),
        });
      }

      // Not in `PAGES`, so not in the sitemap and not in the footer: nobody
      // should arrive at an unsubscribe page from a search result.
      const { unsubscribeHtml } = await import('./src/unsubscribe.ts');
      this.emitFile({
        type: 'asset',
        fileName: 'unsubscribe/index.html',
        source: unsubscribeHtml({
          apiUrl: process.env['VITE_API_URL'] ?? '',
          stylesheets: options.stylesheets,
        }),
      });

      // The page behind a shared trip link. Also out of the sitemap and the
      // footer: these URLs are sent to a handful of people on purpose, and a
      // crawler that indexed one would be publishing it.
      const { tripHtml } = await import('./src/trip.ts');
      this.emitFile({
        type: 'asset',
        fileName: 't/index.html',
        source: tripHtml({
          apiUrl: process.env['VITE_API_URL'] ?? '',
          stylesheets: options.stylesheets,
        }),
      });

      // The privacy policy has to be at a URL that resolves before App Store
      // review will look at a build. While LEGAL_STATUS is 'draft' these carry
      // a banner and a noindex, and they stay out of the sitemap and the
      // footer — see src/legal.ts.
      const { LEGAL_DOCUMENTS, legalHtml } = await import('./src/legal.ts');
      for (const document of LEGAL_DOCUMENTS) {
        this.emitFile({
          type: 'asset',
          fileName: `${document.path}/index.html`,
          source: legalHtml(document, { stylesheets: options.stylesheets }),
        });
      }

      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robotsTxt() });
      this.emitFile({
        type: 'asset',
        fileName: 'sitemap.xml',
        // The build date, not the file's mtime: every page here is generated
        // by this build, so they all changed at the same moment.
        source: sitemapXml({ lastModified: new Date().toISOString().slice(0, 10) }),
      });
    },
  };
}

export default defineConfig({
  resolve: {
    alias: {
      '@kiwi/brand': fileURLToPath(new URL('../../packages/brand/src/index.ts', import.meta.url)),
    },
  },
  plugins: [
    {
      name: 'kiwi-brand-html',
      transformIndexHtml: {
        order: 'pre',
        handler: async (html: string) => {
          // Imported inside the hook: this file is what configures the alias
          // these modules resolve through.
          const { jsonLd } = await import('./src/discovery.ts');
          const { PAGES, urlOf } = await import('./src/pages.ts');
          const home = PAGES[0]!;

          const head = [
            `<link rel="canonical" href="${urlOf(home)}" />`,
            `<meta property="og:url" content="${urlOf(home)}" />`,
            '<meta name="twitter:card" content="summary" />',
            ...jsonLd(home).map(
              (object) =>
                `<script type="application/ld+json">${JSON.stringify(object).replace(/</g, '\\u003c')}</script>`,
            ),
          ].join('\n    ');

          return html
            .replace(/%BRAND_NAME%/g, BRAND.name)
            .replace(/%BRAND_TAGLINE%/g, BRAND.tagline)
            .replace('</head>', `  ${head}\n  </head>`);
        },
      },
    },
    discovery(),
  ],
  server: {
    proxy: { '/api': 'http://localhost:8787' },
  },
});
