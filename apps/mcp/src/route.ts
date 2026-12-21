/**
 * The MCP endpoint, as something that can be mounted.
 *
 * It used to be inline in this app's entry point, which was fine while the
 * MCP server was its own deployment. Before there are paying users it is not:
 * two Railway services cost twice as much as one and serve the same nobody.
 * So the route moved here, and both entry points register it — the standalone
 * server, and the single combined process that runs in the lean setup.
 *
 * Nothing about the route changes between the two. The same token check, the
 * same ledger scoping, the same audit trail. Which process it is running in
 * is a billing decision, not a behavioural one, and splitting the two apart
 * again later is a deployment change rather than a rewrite.
 */

import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { AuthError, bearerToken, type TokenVerifier } from '@kiwi/auth';
import { entitlementOf } from '@kiwi/pricing';
import { BRAND } from '@kiwi/brand';
import type { LedgerStore } from '@kiwi/store';
import type { FastifyInstance } from 'fastify';
import { buildMcpServer } from './server.ts';
import type { Scope, Session } from './tools.ts';

export interface McpRouteOptions {
  readonly store: LedgerStore;
  readonly verifier: TokenVerifier;
  /** Injected, never read from the clock, so a report is reproducible. */
  readonly today: () => string;
  /** Defaults to /mcp. */
  readonly path?: string;
}

export function registerMcpRoute(app: FastifyInstance, options: McpRouteOptions): void {
  const { store, verifier, today } = options;

  app.post(options.path ?? '/mcp', async (request, reply) => {
    const unauthorized = (message: string) =>
      reply
        .status(401)
        .header('www-authenticate', `Bearer realm="${BRAND.slug}", error="invalid_token"`)
        .send({ error: 'unauthorized', message });

    let user;
    try {
      user = await verifier.verify(bearerToken(request.headers.authorization));
    } catch (error) {
      return unauthorized(
        error instanceof AuthError ? error.message : 'Could not verify that token.',
      );
    }

    // MCP is what Pro sells, so the plan is checked here rather than in the
    // app. This route is the reason the entitlement is never read from the
    // client: anyone who can reach it is already holding a valid token and
    // speaking JSON-RPC, so a paywall rendered in a screen protects nothing.
    //
    // 402 rather than 403, and with a sentence rather than a code, because
    // the caller is somebody's AI assistant and the sentence is what it will
    // relay to them.
    const entitlement = entitlementOf(store.getSubscription(user.id), new Date().toISOString());
    if (!entitlement.limits.mcp) {
      return reply.status(402).send({
        error: 'plan_required',
        message:
          `Connecting your own AI to ${BRAND.shortName} is part of Pro. ` +
          'Your ledger is unaffected, and export is available on every plan.',
      });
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
}
