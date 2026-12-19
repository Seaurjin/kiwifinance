import { fileURLToPath } from 'node:url';
import { webTitle } from '@kiwi/brand';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The workspace packages export TypeScript source rather than a build, so the
// app compiles them itself. One less build step between a change and seeing it.
const pkg = (name: string) =>
  fileURLToPath(new URL(`../../packages/${name}/src/index.ts`, import.meta.url));

/**
 * The page title is the one piece of brand that lives in HTML rather than in
 * a component, so it is substituted at build time from the same config
 * everything else reads.
 */
const brandTitle = {
  name: 'kiwi-brand-title',
  transformIndexHtml: (html: string) => html.replace(/%BRAND_TITLE%/g, webTitle),
};

export default defineConfig({
  plugins: [react(), brandTitle],
  resolve: {
    alias: {
      '@kiwi/auth': pkg('auth'),
      '@kiwi/brand': pkg('brand'),
      '@kiwi/core': pkg('core'),
      '@kiwi/ledger': pkg('ledger'),
      '@kiwi/metrics': pkg('metrics'),
      '@kiwi/report-spec': pkg('report-spec'),
      '@kiwi/client': pkg('client'),
    },
  },
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:8787', '/health': 'http://localhost:8787' },
  },
});
