/**
 * Choosing an extractor.
 *
 * One function decides what reads a receipt, and it decides from the
 * environment: a Gemini key makes it Gemini with the deterministic parser
 * behind it; no key makes it the parser alone. Nothing above this has to know
 * which — the capture route, the share sheet and the tests all call the same
 * router and get drafts back.
 *
 * That is also what keeps the product demonstrable with no credential at all,
 * which is the state the repository ships in.
 */

import { ModelRouter, type ProviderAdapter } from './router.ts';
import type { BudgetGuard } from './budget.ts';
import { sanitiseDrafts } from './sanitise.ts';
import { DEFAULT_ROUTING, type RoutingTable } from './routing.ts';
import type { Region } from './contracts.ts';
import { createGeminiAdapter } from './gemini-adapter.ts';
import { createStubExtractor } from './stub-adapter.ts';

export interface ExtractionOptions {
  /** Server-side only. Absent means the deterministic parser. */
  readonly apiKey?: string | undefined;
  /** Assumed when a capture names no currency. */
  readonly baseCurrency: string;
  /** Injected, never read from the clock, so extraction is reproducible. */
  readonly today: string;
  readonly fetch?: typeof fetch | undefined;
  readonly model?: string | undefined;
  /**
   * The spend ceiling. When it says no, this router is built without the
   * model at all, so the request is served by the parser rather than
   * refused — a capture still works, it is just read less well.
   */
  readonly budget?: BudgetGuard | undefined;
  /** Whose call this is, for the per-user limit. */
  readonly userId?: string | undefined;
}

export interface ExtractionSetup {
  readonly router: ModelRouter;
  readonly provider: 'gemini' | 'stub';
  /** Set when a model was configured but the budget said no. */
  readonly withheld?: { reason: string; detail: string } | undefined;
  /** One line for the startup log and for the API's own health output. */
  readonly describe: string;
  /** True when the extractor can read an image rather than only text. */
  readonly readsImages: boolean;
}

/**
 * Whatever produced the drafts, their strings came off a receipt. Cleaning
 * them here means every provider is covered by the same rule, including one
 * added later.
 */
function sanitising(adapter: ProviderAdapter): ProviderAdapter {
  return {
    id: adapter.id,
    async invoke(request) {
      const response = await adapter.invoke(request);
      return { ...response, output: sanitiseDrafts(response.output) };
    },
  };
}

/**
 * The routing table extraction uses. Exported so a test can build a router
 * with the same routes and a different adapter behind them.
 */
export function extractionRoutingTable(options: { model?: string; useModel?: boolean } = {}): RoutingTable {
  const extract = options.useModel === true
    ? {
        provider: 'google' as const,
        model: options.model ?? 'gemini-3.7-flash',
        fallbacks: [{ provider: 'stub' as const, model: 'deterministic' }],
      }
    : { provider: 'stub' as const, model: 'deterministic' };

  return {
    ...DEFAULT_ROUTING,
    global: { ...DEFAULT_ROUTING.global, extract },
    // Mainland China may not be served by an overseas model (NFR-C-05), and
    // the router refuses such a table at construction time. Until a domestic
    // provider is wired up, that region extracts with the parser.
    cn: { ...DEFAULT_ROUTING.cn, extract: { provider: 'stub', model: 'deterministic' } },
  };
}

export function createExtractionRouter(options: ExtractionOptions): ExtractionSetup {
  const stub = createStubExtractor({ baseCurrency: options.baseCurrency, today: options.today });
  const configured = (options.apiKey ?? '') !== '';
  const model = options.model ?? 'gemini-3.7-flash';

  // Asked before the router is built, not inside it: past the cap there is no
  // model in the table at all, so no code path can spend anything.
  const decision =
    configured && options.budget !== undefined
      ? options.budget.check(options.userId ?? 'anonymous')
      : ({ allowed: true } as const);

  const hasKey = configured && decision.allowed;
  const table = extractionRoutingTable({ model, useModel: hasKey });

  const adapters = (
    hasKey
      ? [stub, createGeminiAdapter({ apiKey: options.apiKey!, ...(options.fetch ? { fetch: options.fetch } : {}) })]
      : [stub]
  ).map(sanitising);

  return {
    router: new ModelRouter(table, adapters),
    provider: hasKey ? 'gemini' : 'stub',
    ...(decision.allowed
      ? {}
      : { withheld: { reason: decision.reason, detail: decision.detail } }),
    describe: hasKey
      ? `extraction: ${model}, deterministic parser as fallback`
      : decision.allowed
        ? 'extraction: deterministic parser (no GEMINI_API_KEY set)'
        : `extraction: deterministic parser — budget reached (${decision.detail})`,
    readsImages: hasKey,
  };
}

/** The region a request belongs to. Compliance, not geography-for-its-own-sake. */
export function regionFrom(value: string | undefined): Region {
  return value === 'cn' ? 'cn' : 'global';
}
