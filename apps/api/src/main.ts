/**
 * Dev entry point.
 *
 * Opens an in-memory ledger and seeds it, so `pnpm dev` gives a running API
 * with data in it and nothing to configure. Point KIWI_DB at a file to keep
 * the data between restarts.
 *
 * The seeded ledger belongs to the development user, because every route is
 * scoped to an owner now. With no Supabase project configured the verifier
 * accepts `local:<user-id>` tokens — which is why the demo keeps working
 * offline, and why the startup line says so out loud.
 */

import { BRAND } from '@kiwi/brand';
import { createVerifier } from '@kiwi/auth';
import { createExtractionRouter } from '@kiwi/model-router';
import { storageFromEnv } from '@kiwi/storage';
import { LedgerStore, seedDemo } from '@kiwi/store';
import { buildServer } from './server.ts';

/** The owner of the seeded ledger, and the subject of the dev token. */
const DEMO_USER = process.env['KIWI_DEMO_USER'] ?? 'demo';

const today = (): string => new Date().toISOString().slice(0, 10);

const store = LedgerStore.open(process.env['KIWI_DB'] ?? ':memory:');
const seeded = seedDemo(store, today(), { ownerId: DEMO_USER });

const verifier = createVerifier();
const storage = storageFromEnv();
const app = buildServer({ store, today, verifier, storage });
const port = Number(process.env['PORT'] ?? 8787);

await app.listen({ port, host: '0.0.0.0' });

console.log(`${BRAND.name} API on http://localhost:${port}  ledger=${seeded.ledgerId}`);
console.log(`auth: ${verifier.describe}`);
console.log(storage.describe);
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
