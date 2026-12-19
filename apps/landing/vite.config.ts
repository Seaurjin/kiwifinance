import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { BRAND } from '../../packages/brand/src/index.ts';

/**
 * The landing page is one HTML file and one script: it has to load fast on a
 * phone, on a link from somewhere else, and it has nothing to be a framework
 * about.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@kiwi/brand': fileURLToPath(new URL('../../packages/brand/src/index.ts', import.meta.url)),
    },
  },
  plugins: [
    {
      name: 'kiwi-brand-html',
      transformIndexHtml: (html: string) =>
        html
          .replace(/%BRAND_NAME%/g, BRAND.name)
          .replace(/%BRAND_TAGLINE%/g, BRAND.tagline),
    },
  ],
  server: {
    proxy: { '/api': 'http://localhost:8787' },
  },
});
