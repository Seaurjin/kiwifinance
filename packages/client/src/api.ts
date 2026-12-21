/**
 * The API client.
 *
 * One implementation for both apps. It uses global fetch, which React Native
 * and every browser provide, and keeps no framework dependency so it can be
 * imported from a React component, a widget extension's bridge, or a script.
 */

import type { Account, Budget, Category, Ledger, Transaction } from '@kiwi/ledger';
import type { Entitlement, Limits, Plan, PlanId, Price } from '@kiwi/pricing';
import type { MetricDefinition } from '@kiwi/metrics';
import type { FactSet, ReportSpec } from '@kiwi/report-spec';

export interface ApiErrorBody {
  error: string;
  message?: string;
  violations?: { path: string; message: string }[];
  existingId?: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody,
  ) {
    super(body.message ?? body.error);
    this.name = 'ApiError';
  }

  /** True when a report spec was rejected, which is a retryable authoring problem. */
  get isSpecInvalid(): boolean {
    return this.body.error === 'spec_invalid';
  }
}

export interface Draft {
  amountMinor: number;
  currency: string;
  date: string;
  merchantName: string | null;
  categorySlug: string | null;
  note: string | null;
  confidence: number;
}

export interface LedgerOverview {
  ledger: Ledger;
  accounts: Account[];
  budgets: Budget[];
  pendingCount: number;
}

/**
 * What the planner decided that the user did not say. Declared here rather
 * than imported from @kiwi/planner: this is the wire shape, and the apps
 * should not pull the planner's dependencies into their bundles to read it.
 */
export interface PlanNote {
  kind: 'assumption' | 'ignored' | 'filter' | 'fallback';
  message: string;
}

export interface ReportPlan {
  spec: ReportSpec;
  source: 'template' | 'model';
  template?: string;
  confidence: number;
  notes: PlanNote[];
  question: string;
}

export interface SavedReport {
  id: string;
  ledgerId: string;
  name: string;
  spec: ReportSpec;
  createdBy: string;
  createdAt: string;
}

export type MetricCatalogueEntry = Pick<
  MetricDefinition,
  'id' | 'label' | 'unit' | 'returns' | 'description'
>;

/** How the client proves who is asking. */
export interface KiwiClientOptions {
  /**
   * A bearer token, or a function returning the current one. A function is
   * the useful shape: a session refreshes, and a client that captured the
   * token once would keep sending the expired one.
   */
  readonly token?:
    | string
    | (() => string | null)
    | (() => Promise<string | null>)
    | undefined;
  readonly fetch?: typeof fetch | undefined;
}

/**
 * What `GET /api/account` answers.
 *
 * The plan table travels with it, so the paywall renders from one source
 * rather than from a copy of the price list compiled into the app. A price
 * change then reaches a build that is already on someone's phone.
 */
export interface AccountStatus {
  readonly plan: PlanId;
  /** False until the one onboarding question has been answered. */
  readonly onboarded: boolean;
  readonly onTrial: boolean;
  readonly trialDaysLeft: number;
  readonly lapsed: boolean;
  readonly limits: Limits;
  readonly usage: {
    readonly aiCapturesThisMonth: number;
    readonly aiCapturesRemaining: number | null;
  };
  readonly referral: {
    /** This account's own code, to share. */
    readonly code: string;
    /** How many accounts have come in on it. */
    readonly claims: number;
    readonly daysEarned: number;
    /** What one referral is worth, so no client hard-codes it. */
    readonly days: number;
    readonly maxDays: number;
    /** Whether this account has already used somebody else's code. */
    readonly claimed: boolean;
    /** Referred friends who went on to pay. */
    readonly payingFriends: number;
    /** Days of Plus one paying friend is worth. */
    readonly monthDays: number;
    readonly monthMaxDays: number;
    /**
     * Granted and not yet spent.
     *
     * Non-zero when a month was earned while this account was itself paying:
     * the days are held rather than applied, because trial time underneath a
     * live subscription would expire unused.
     */
    readonly heldDays: number;
  };
  /**
   * Which arm this account is in, per experiment, decided by the server.
   *
   * With no experiment running every value is the control, which is the
   * behaviour the app had before any of this existed — so a client may read
   * these to place a prompt, and must never read them to decide what somebody
   * is entitled to. That is the server's answer, above.
   */
  readonly experiments: Readonly<Record<string, string>>;
  /** Where the trial ask goes, and how soon it may come back once dismissed. */
  readonly paywall: {
    readonly showAt: 'limit' | 'first_capture';
    readonly dismissible: true;
    readonly remindAfterDays: number;
  };
  /** Which `plan-cadence` pairs can be bought on the web. Empty until set up. */
  readonly webCheckout: readonly string[];
  readonly plans: readonly Plan[];
  readonly foundingYear: Price;
  readonly trialDays: number;
}

export class KiwiClient {
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;
  readonly #token: () => string | null | Promise<string | null>;

  constructor(baseUrl: string, options: KiwiClientOptions = {}) {
    this.#baseUrl = baseUrl;
    // A browser's fetch must be called with the global as its receiver; held
    // as a bare field it throws "Illegal invocation" the first time it runs.
    this.#fetch = (options.fetch ?? globalThis.fetch).bind(globalThis);
    const token = options.token;
    this.#token = typeof token === 'function' ? token : () => token ?? null;
  }

  async #request<T>(path: string, init?: RequestInit): Promise<T> {
    const token = await this.#token();
    const response = await this.#fetch(`${this.#baseUrl}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        ...(init?.headers ?? {}),
      },
    });

    if (!response.ok) {
      let body: ApiErrorBody = { error: `http_${response.status}` };
      try {
        body = (await response.json()) as ApiErrorBody;
      } catch {
        // A non-JSON error body is still an error; the status carries the meaning.
      }
      throw new ApiError(response.status, body);
    }

    return (await response.json()) as T;
  }

  health(): Promise<{ ok: boolean; today: string }> {
    return this.#request('/health');
  }

  listLedgers(): Promise<{ ledgers: Ledger[] }> {
    return this.#request('/api/ledgers');
  }

  /**
   * The plan in force, its limits, and what is left of them.
   *
   * Always read from the server, never assembled here. The server is what
   * will refuse the next capture, so anything the client works out for itself
   * is a second opinion that will eventually be the wrong one — and the user
   * would meet that disagreement as a refusal in the middle of recording
   * something.
   */
  account(): Promise<AccountStatus> {
    return this.#request('/api/account');
  }

  /**
   * Where to buy a plan on the web.
   *
   * Returns a URL to open, or throws when nothing is on sale on the web yet —
   * which is the repository's shipped state, and why the app reads
   * `webCheckout` before offering the button.
   */
  checkoutUrl(plan: PlanId, cadence: 'monthly' | 'yearly'): Promise<{ url: string }> {
    return this.#request(`/api/billing/checkout?plan=${plan}&cadence=${cadence}`);
  }

  /** Claim somebody's referral code. Once per account, ever. */
  claimReferral(code: string): Promise<{ ok: boolean; days: number; message: string }> {
    return this.#request('/api/account/referral', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  }

  /**
   * The two onboarding answers. Both optional; skipping leaves a working
   * ledger.
   */
  onboarding(input: {
    baseCurrency?: string;
    heardFrom?: string;
  }): Promise<{ ok: boolean; baseCurrency?: string; heardFrom?: string }> {
    return this.#request('/api/account/onboarding', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  /**
   * Deletes the account and everything in it. Not recoverable.
   *
   * The confirmation phrase is sent from here rather than taken as an
   * argument, so there is one spelling of it and a caller cannot accidentally
   * satisfy it with a truthy value.
   */
  deleteAccount(): Promise<{
    ok: boolean;
    deleted: { ledgers: number; transactions: number; savedReports: number };
    signInRemains: boolean;
    message: string;
  }> {
    return this.#request('/api/account', {
      method: 'DELETE',
      body: JSON.stringify({ confirm: 'delete my account' }),
    });
  }

  /** Starts the trial. Idempotent: the same trial comes back if one exists. */
  startTrial(): Promise<{ trialEndsAt: string; started: boolean; entitlement: Entitlement }> {
    return this.#request('/api/account/trial', { method: 'POST' });
  }

  overview(ledgerId: string): Promise<LedgerOverview> {
    return this.#request(`/api/ledgers/${ledgerId}`);
  }

  categories(ledgerId: string): Promise<{ categories: Category[] }> {
    return this.#request(`/api/ledgers/${ledgerId}/categories`);
  }

  transactions(
    ledgerId: string,
    query: { from?: string; to?: string; status?: string; limit?: number } = {},
  ): Promise<{ transactions: Transaction[] }> {
    const search = new URLSearchParams(
      Object.entries(query).flatMap<[string, string]>(([key, value]) =>
        value === undefined ? [] : [[key, String(value)]],
      ),
    );
    const suffix = search.toString().length > 0 ? `?${search}` : '';
    return this.#request(`/api/ledgers/${ledgerId}/transactions${suffix}`);
  }

  createTransaction(
    ledgerId: string,
    body: Record<string, unknown>,
  ): Promise<{ transaction: Transaction }> {
    return this.#request(`/api/ledgers/${ledgerId}/transactions`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  updateTransaction(
    id: string,
    patch: Record<string, unknown>,
  ): Promise<{ transaction: Transaction }> {
    return this.#request(`/api/transactions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  deleteTransaction(id: string): Promise<{ ok: boolean; recoverable: boolean }> {
    return this.#request(`/api/transactions/${id}`, { method: 'DELETE' });
  }

  trace(id: string): Promise<{ transaction: Transaction; provenance: unknown }> {
    return this.#request(`/api/transactions/${id}/trace`);
  }

  lookup(ids: string[]): Promise<{ transactions: Transaction[] }> {
    return this.#request('/api/transactions/lookup', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
  }

  metrics(): Promise<{ metrics: MetricCatalogueEntry[] }> {
    return this.#request('/api/metrics');
  }

  reports(): Promise<{
    standard: { id: string; title: string; description: string }[];
    pending: { id: string; title: string; needs: string[] }[];
  }> {
    return this.#request('/api/reports');
  }

  standardReport(
    ledgerId: string,
    reportId: string,
    window?: { from: string; to: string },
  ): Promise<{ report: { id: string; title: string }; spec: ReportSpec; factSet: FactSet }> {
    const suffix = window === undefined ? '' : `?from=${window.from}&to=${window.to}`;
    return this.#request(`/api/ledgers/${ledgerId}/reports/${reportId}${suffix}`);
  }

  runSpec(ledgerId: string, spec: unknown): Promise<{ factSet: FactSet }> {
    return this.#request(`/api/ledgers/${ledgerId}/reports/run`, {
      method: 'POST',
      body: JSON.stringify(spec),
    });
  }

  /**
   * Ask for a report in plain language. Comes back with the spec as well as
   * the figures, so the user can see what was measured before reading a
   * number, and can save the spec to run again next month.
   */
  planReport(ledgerId: string, question: string): Promise<{ plan: ReportPlan; factSet: FactSet }> {
    return this.#request(`/api/ledgers/${ledgerId}/reports/plan`, {
      method: 'POST',
      body: JSON.stringify({ question }),
    });
  }

  saveReport(ledgerId: string, name: string, spec: ReportSpec): Promise<{ report: SavedReport }> {
    return this.#request(`/api/ledgers/${ledgerId}/saved-reports`, {
      method: 'POST',
      body: JSON.stringify({ name, spec }),
    });
  }

  savedReports(ledgerId: string): Promise<{ reports: SavedReport[] }> {
    return this.#request(`/api/ledgers/${ledgerId}/saved-reports`);
  }

  extract(ledgerId: string, text: string): Promise<{ drafts: Draft[]; extractedBy: string }> {
    return this.#request(`/api/ledgers/${ledgerId}/capture/extract`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
  }

  /**
   * A screenshot or a photo, base64. Nothing is stored by this call: the
   * image travels to the model and back, and what persists is the draft the
   * user confirms.
   */
  extractImage(
    ledgerId: string,
    image: { base64: string; mimeType?: string; note?: string },
  ): Promise<{
    drafts: Draft[];
    extractedBy: string;
    /** Set when the original was kept; pass it to `commit`. */
    provenanceId: string | null;
    originalKept: boolean;
  }> {
    return this.#request(`/api/ledgers/${ledgerId}/capture/extract-image`, {
      method: 'POST',
      body: JSON.stringify({
        imageBase64: image.base64,
        mimeType: image.mimeType ?? 'image/jpeg',
        note: image.note ?? '',
      }),
    });
  }

  commit(
    ledgerId: string,
    body: {
      accountId: string;
      source?: string;
      extractedBy?: string;
      /** From `extractImage`, so the row keeps the image it was read from. */
      provenanceId?: string | null;
      drafts: Partial<Draft>[];
    },
  ): Promise<{ transactions: Transaction[] }> {
    return this.#request(`/api/ledgers/${ledgerId}/capture/commit`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  /**
   * A short-lived link to the image behind a row (FR-CAP-09). Null when there
   * is no original, or when its retention period has passed.
   */
  async receiptLink(transactionId: string): Promise<string | null> {
    try {
      const { url } = await this.#request<{ url: string }>(
        `/api/transactions/${transactionId}/receipt`,
      );
      return url;
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 410)) return null;
      throw error;
    }
  }

  skillBundle(
    ledgerId: string,
    reportId: string,
  ): Promise<{ bundle: { slug: string; files: Record<string, string> } }> {
    return this.#request(`/api/ledgers/${ledgerId}/reports/${reportId}/skill`);
  }

  mcpAccess(ledgerId: string): Promise<{
    entries: {
      id: string;
      client: string;
      tool: string;
      scope: 'read' | 'write';
      summary: string;
      rowCount: number;
      at: string;
    }[];
  }> {
    return this.#request(`/api/ledgers/${ledgerId}/mcp-access`);
  }

  /**
   * A link the browser follows itself, so it cannot carry an Authorization
   * header — the token rides in the query string instead. The API accepts it
   * there for this one route only.
   */
  async exportUrl(ledgerId: string): Promise<string> {
    const token = await this.#token();
    const query = token === null ? '' : `?token=${encodeURIComponent(token)}`;
    return `${this.#baseUrl}/api/ledgers/${ledgerId}/export.csv${query}`;
  }
}
