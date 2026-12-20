/**
 * Dev entry point.
 *
 * Opens an in-memory ledger and seeds it, so `pnpm dev` gives a running API
 * with data in it and nothing to configure. Point KIWI_DB at a file to keep
 * the data between restarts — and note that the seed then runs at most once,
 * and never in production: see `seedDemoOnce`.
 *
 * The seeded ledger belongs to the development user, because every route is
 * scoped to an owner now. With no Supabase project configured the verifier
 * accepts `local:<user-id>` tokens — which is why the demo keeps working
 * offline, and why the startup line says so out loud.
 *
 * With KIWI_WITH_MCP set, this process also serves /mcp. That is the lean
 * deployment: one Railway service instead of two, which before there are
 * paying users is the difference between a $5 plan and a $10 one. The route
 * is identical either way — which process it runs in is a billing decision,
 * and separating them again is a deployment change, not a rewrite.
 */

import { BRAND } from '@kiwi/brand';
import { createVerifier } from '@kiwi/auth';
import { createBudgetGuard, createExtractionRouter, limitsFromEnv } from '@kiwi/model-router';
import { storageFromEnv } from '@kiwi/storage';
import { LedgerStore, seedDemoOnce } from '@kiwi/store';
import { registerMcpRoute } from '@kiwi/mcp/route';
import { buildServer } from './server.ts';

/** The owner of the seeded ledger, and the subject of the dev token. */
const DEMO_USER = process.env['KIWI_DEMO_USER'] ?? 'demo';

const today = (): string => new Date().toISOString().slice(0, 10);

const store = LedgerStore.open(process.env['KIWI_DB'] ?? ':memory:');
const demo = seedDemoOnce(store, today(), { ownerId: DEMO_USER });

const verifier = createVerifier();
const storage = storageFromEnv();
const budget = createBudgetGuard({ usage: store, limits: limitsFromEnv() });
const app = buildServer({ store, today, verifier, storage, budget });

const withMcp = (process.env['KIWI_WITH_MCP'] ?? '') !== '';
if (withMcp) registerMcpRoute(app, { store, verifier, today });

const port = Number(process.env['PORT'] ?? 8787);

await app.listen({ port, host: '0.0.0.0' });

console.log(
  `${BRAND.name} API on http://localhost:${port}` +
    (demo.ledgerId === null ? '' : `  ledger=${demo.ledgerId}`),
);
console.log(demo.describe);
console.log(`auth: ${verifier.describe}`);
console.log(storage.describe);
console.log(`${budget.describe} (spent so far: $${budget.spentThisMonth().toFixed(2)})`);
console.log(withMcp ? `mcp: mounted at /mcp in this process` : 'mcp: not in this process');
console.log(
  `${
    createExtractionRouter({
      baseCurrency: 'SGD',
      today: today(),
      apiKey: process.env['GEMINI_API_KEY'],
    }).describe
  }`,
);
if (verifier.mode === 'local') {
  console.log(`      send  Authorization: Bearer local:${DEMO_USER}`);
}
