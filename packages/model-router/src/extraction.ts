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

import { ModelRouter } from './router.ts';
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
}

export interface ExtractionSetup {
  readonly router: ModelRouter;
  readonly provider: 'gemini' | 'stub';
  /** One line for the startup log and for the API's own health output. */
  readonly describe: string;
  /** True when the extractor can read an image rather than only text. */
  readonly readsImages: boolean;
}

export function createExtractionRouter(options: ExtractionOptions): ExtractionSetup {
  const stub = createStubExtractor({ baseCurrency: options.baseCurrency, today: options.today });
  const hasKey = (options.apiKey ?? '') !== '';
  const model = options.model ?? 'gemini-3.7-flash';

  const extract = hasKey
    ? { provider: 'google' as const, model, fallbacks: [{ provider: 'stub' as const, model: 'deterministic' }] }
    : { provider: 'stub' as const, model: 'deterministic' };

  const table: RoutingTable = {
    ...DEFAULT_ROUTING,
    global: { ...DEFAULT_ROUTING.global, extract },
    // Mainland China may not be served by an overseas model (NFR-C-05), and
    // the router refuses such a table at construction time. Until a domestic
    // provider is wired up, that region extracts with the parser.
    cn: { ...DEFAULT_ROUTING.cn, extract: { provider: 'stub', model: 'deterministic' } },
  };

  const adapters = hasKey
    ? [stub, createGeminiAdapter({ apiKey: options.apiKey!, ...(options.fetch ? { fetch: options.fetch } : {}) })]
    : [stub];

  return {
    router: new ModelRouter(table, adapters),
    provider: hasKey ? 'gemini' : 'stub',
    describe: hasKey
      ? `extraction: ${model}, deterministic parser as fallback`
      : 'extraction: deterministic parser (no GEMINI_API_KEY set)',
    readsImages: hasKey,
  };
}

/** The region a request belongs to. Compliance, not geography-for-its-own-sake. */
export function regionFrom(value: string | undefined): Region {
  return value === 'cn' ? 'cn' : 'global';
}
