/**
 * Remote MCP entry point.
 *
 * Stateless Streamable HTTP: each request carries its own session, so the
 * server can be restarted or scaled without dropping a connection.
 *
 * The bearer token is the same one the API takes — a Supabase session, or a
 * local development token — and it decides two things: whose ledgers are
 * reachable at all, and whether this connection may write. Scopes default to
 * read, so a token that says nothing about them hands an outside model
 * nothing beyond reading.
 *
 * Full OAuth 2.1 with PKCE and dynamic client registration (FR-OPN-04) is the
 * next step and needs a deployed authorisation server. What decides what an
 * outside AI can actually do — whose data, read or write, and a log of every
 * call — is in place and tested now.
 */

import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { AuthError, bearerToken, createVerifier } from '@kiwi/auth';
import { LedgerStore, seedDemo } from '@kiwi/store';
import { BRAND } from '@kiwi/brand';
import Fastify from 'fastify';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { buildMcpServer } from './server.ts';
import type { Scope, Session } from './tools.ts';

const today = (): string => new Date().toISOString().slice(0, 10);

const DEMO_USER = process.env['KIWI_DEMO_USER'] ?? 'demo';

const store = LedgerStore.open(process.env['KIWI_DB'] ?? ':memory:');
const seeded = seedDemo(store, today(), { ownerId: DEMO_USER });

const verifier = createVerifier();

const app = Fastify({ logger: false });

app.post('/mcp', async (request, reply) => {
  const unauthorized = (message: string) =>
    reply
      .status(401)
      .header('www-authenticate', `Bearer realm="${BRAND.slug}", error="invalid_token"`)
      .send({ error: 'unauthorized', message });

  let user;
  try {
    user = await verifier.verify(bearerToken(request.headers.authorization));
  } catch (error) {
    return unauthorized(error instanceof AuthError ? error.message : 'Could not verify that token.');
  }

  // Which ledger: the one named, if it is theirs, or their first. A ledger
  // that belongs to someone else is reported as missing, exactly as over the
  // API — an outside model should not learn that an id is real.
  const requested = (request.query as { ledger?: string } | undefined)?.ledger;
  const ledger =
    requested === undefined ? store.listLedgers(user.id)[0] : store.getLedger(requested, user.id);

  if (ledger === undefined || ledger === null) {
    return reply.status(404).send({ error: 'no_ledger', message: 'No ledger for this account.' });
  }

  const session: Session = {
    ledgerId: ledger.id,
    client: user.email ?? user.id,
    scopes: [...user.scopes] as Scope[],
    today,
  };

  const server = buildMcpServer(store, session);
  // Stateless: undefined means "no session id", so each request stands alone.
  // Giving it a generator would make the transport stateful, and since a fresh
  // server is built per request there would be nothing for a session to
  // continue into — the second call would be told the server is not initialised.
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    // The option is typed as required, but undefined is what the SDK reads as
    // "stateless"; under exactOptionalPropertyTypes the two do not unify.
  } as unknown as ConstructorParameters<typeof StreamableHTTPServerTransport>[0]);

  reply.raw.on('close', () => {
    void transport.close();
    void server.close();
  });

  // The SDK's Transport interface declares onclose as required while the
  // transport class leaves it optional, so under exactOptionalPropertyTypes the
  // two do not unify. Both objects are the SDK's own; this narrows a typing
  // mismatch, not a behavioural one.
  await server.connect(transport as unknown as Parameters<McpServer['connect']>[0]);
  await transport.handleRequest(request.raw, reply.raw, request.body);
  return reply;
});

// Railway injects PORT; MCP_PORT is the local override.
const port = Number(process.env['MCP_PORT'] ?? process.env['PORT'] ?? 8788);
await app.listen({ port, host: '0.0.0.0' });
console.log(`${BRAND.name} MCP on http://localhost:${port}/mcp  ledger=${seeded.ledgerId}`);
console.log(`auth: ${verifier.describe}`);
if (verifier.mode === 'local') {
  console.log(`      read-only:  Bearer local:${DEMO_USER}`);
  console.log(`      read+write: Bearer local:${DEMO_USER}:write`);
}
