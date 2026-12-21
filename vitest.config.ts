import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const pkg = (name: string) =>
  fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@kiwi/auth': pkg('auth'),
      '@kiwi/backup': pkg('backup'),
      // The longer specifier first: Vite matches aliases by prefix.
      '@kiwi/brand/listing': fileURLToPath(
        new URL('./packages/brand/src/listing.ts', import.meta.url),
      ),
      '@kiwi/brand/scan': fileURLToPath(new URL('./packages/brand/src/scan.ts', import.meta.url)),
      '@kiwi/brand': pkg('brand'),
      '@kiwi/core': pkg('core'),
      '@kiwi/email': pkg('email'),
      '@kiwi/eval': pkg('eval'),
      '@kiwi/experiments': pkg('experiments'),
      '@kiwi/funnel': pkg('funnel'),
      '@kiwi/trip': pkg('trip'),
      '@kiwi/ledger': pkg('ledger'),
      '@kiwi/mcp/route': fileURLToPath(new URL('./apps/mcp/src/route.ts', import.meta.url)),
      '@kiwi/metrics': pkg('metrics'),
      '@kiwi/model-router': pkg('model-router'),
      '@kiwi/report-spec': pkg('report-spec'),
      '@kiwi/planner': pkg('planner'),
      // The longer specifier first: Vite matches aliases by prefix.
      '@kiwi/pricing/stripe-verify': fileURLToPath(
        new URL('./packages/pricing/src/stripe-verify.ts', import.meta.url),
      ),
      '@kiwi/pricing': pkg('pricing'),
      '@kiwi/storage': pkg('storage'),
      '@kiwi/store': pkg('store'),
      '@kiwi/telemetry': pkg('telemetry'),
      '@kiwi/client': pkg('client'),
    },
  },
  test: {
    include: [
      'packages/*/test/**/*.test.ts',
      'apps/*/test/**/*.test.ts',
      'scripts/test/**/*.test.ts',
    ],
    environment: 'node',
    server: {
      deps: {
        // node:sqlite is still flagged experimental, so it is missing from
        // module.builtinModules and Vite tries to resolve it from disk.
        external: [/^node:sqlite$/],
      },
    },
  },
});
