/**
 * Remote MCP entry point, as its own process.
 *
 * Stateless Streamable HTTP: each request carries its own session, so the
 * server can be restarted or scaled without dropping a connection.
 *
 * The route itself lives in `route.ts`, because before there are paying users
 * the MCP endpoint runs inside the API's process rather than its own service
 * — two Railway services cost twice as much as one and serve the same nobody.
 * This file is what runs once that is worth separating again.
 *
 * The bearer token is the same one the API takes — a Supabase session, or a
 * local development token — and it decides two things: whose ledgers are
 * reachable at all, and whether this connection may write. Scopes default to
 * read, so a token that says nothing about them hands an outside model
 * nothing beyond reading.
 */

import { createVerifier } from '@kiwi/auth';
import { BRAND } from '@kiwi/brand';
import { LedgerStore, seedDemoOnce } from '@kiwi/store';
import Fastify from 'fastify';
import { registerMcpRoute } from './route.ts';

const today = (): string => new Date().toISOString().slice(0, 10);

const DEMO_USER = process.env['KIWI_DEMO_USER'] ?? 'demo';

const store = LedgerStore.open(process.env['KIWI_DB'] ?? ':memory:');
const demo = seedDemoOnce(store, today(), { ownerId: DEMO_USER });

const verifier = createVerifier();

const app = Fastify({ logger: false });
registerMcpRoute(app, { store, verifier, today });

// Railway injects PORT; MCP_PORT is the local override.
const port = Number(process.env['MCP_PORT'] ?? process.env['PORT'] ?? 8788);
await app.listen({ port, host: '0.0.0.0' });

console.log(
  `${BRAND.name} MCP on http://localhost:${port}/mcp` +
    (demo.ledgerId === null ? '' : `  ledger=${demo.ledgerId}`),
);
console.log(demo.describe);
console.log(`auth: ${verifier.describe}`);
if (verifier.mode === 'local') {
  console.log(`      read-only:  Bearer local:${DEMO_USER}`);
  console.log(`      read+write: Bearer local:${DEMO_USER}:write`);
}
