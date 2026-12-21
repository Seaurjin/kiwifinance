/**
 * The API.
 *
 * It is a thin layer: routes resolve a ledger, hand work to the store or the
 * metric engine, and translate domain errors into status codes. No figure is
 * computed here, and no route may assemble one — anything numeric comes back
 * from @kiwi/metrics through a report spec.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import cors from '@fastify/cors';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import {
  AuthError,
  bearerToken,
  createVerifier,
  type AuthUser,
  type TokenVerifier,
} from '@kiwi/auth';
import {
  isCurrencyCode,
  isIsoDate,
  minorUnitsPerMajor,
  period as makePeriod,
  monthOf,
  monthKey,
  type IsoDate,
} from '@kiwi/core';
import { LedgerInvariantError, type Transaction } from '@kiwi/ledger';
import { defaultRegistry, runMetrics } from '@kiwi/metrics';
import {
  createBudgetGuard,
  createExtractionRouter,
  limitsFromEnv,
  type BudgetGuard,
  type ExtractionSetup,
  type Region,
} from '@kiwi/model-router';
import { QuestionEmptyError, TemplatePlanner, type Planner } from '@kiwi/planner';
import {
  FOUNDING_YEAR,
  PLANS,
  TRIAL_DAYS,
  entitlementOf,
  REFERRAL_DAYS,
  REFERRAL_MAX_DAYS,
  TRIAL_GRANTS,
  checkoutUrl,
  extendTrial,
  GIVE_A_MONTH_DAYS,
  GIVE_A_MONTH_MAX_DAYS,
  creditBalance,
  creditToSpend,
  giveAMonthDaysEarned,
  isMeaningful,
  judgePaidReferral,
  isMeaningfulStripeEvent,
  judgeReferral,
  parseStripeEvent,
  parseWebhook,
  planById,
  referralDaysEarned,
  stripeConfigFromEnv,
  subscriptionFromStripe,
  subscriptionFrom,
  trialEndingAt,
  webPlansAvailable,
  withinLimit,
  type Cadence,
  type Entitlement,
  type PlanId,
  type StripeConfig,
} from '@kiwi/pricing';
import { verifyStripeSignature } from '@kiwi/pricing/stripe-verify';
import { runBackup } from '@kiwi/backup';
import { BRAND } from '@kiwi/brand';
import {
  EXPERIMENTS,
  NOTHING_RUNNING,
  PAYWALL,
  TRIAL_LENGTH,
  isRunning,
  paywallPolicyFor,
  resultOf,
  runningFromEnv,
  trialDaysFor,
  variantFor,
  variantsFor,
  type Running,
} from '@kiwi/experiments';
import { funnelRows, median, tally, type FunnelStep } from '@kiwi/funnel';
import {
  FULL_DETAIL,
  TRIP_METRICS,
  shareOptions,
  tripReport,
  tripSvg,
  tripText,
  whatThisReveals,
  type ShareOptions,
} from '@kiwi/trip';
import {
  accountDeleted,
  senderFromEnv,
  waitlistConfirmation,
  type EmailMessage,
  type EmailSender,
} from '@kiwi/email';
import { receiptKey, storageFromEnv, type ReceiptStorage } from '@kiwi/storage';
import { telemetryFromEnv, type Telemetry } from '@kiwi/telemetry';
import {
  SpecValidationError,
  STANDARD_REPORTS,
  PENDING_REPORTS,
  executeSpec,
  exportReportAsSkill,
  parseSpec,
  standardReport,
  validateSpec,
} from '@kiwi/report-spec';
import {
  DuplicateCaptureError,
  LedgerNotEmptyError,
  LedgerStore,
  type NewTransaction,
} from '@kiwi/store';

/**
 * The caller, attached by the authentication hook.
 *
 * It is optional on the type and required by `userOf`, so a handler that
 * forgets to ask fails loudly rather than reading somebody else's ledger.
 */
declare module 'fastify' {
  interface FastifyRequest {
    kiwiUser?: AuthUser;
    /** The exact bytes of a webhook body, kept only where a signature needs them. */
    rawBody?: string;
  }
}

/**
 * Open to anyone: no ledger behind them, nothing to scope.
 *
 * The waitlist is public by necessity — the whole point is that the person
 * has no account yet. It is the only write a stranger can make, so it is
 * deliberately the narrowest one in the API: an email in, a code out, and no
 * way to read the list back.
 */
const PUBLIC_PATHS = new Set(['/health', '/api/waitlist']);

/**
 * The one read a stranger may make: a shared trip card, by its token.
 *
 * A prefix rather than an exact path, because the token is in the URL. That
 * is the whole of the access control, so the token is 32 URL-safe characters
 * from `randomBytes` — not a short code like a referral, which exists to be
 * typed out loud and is short enough to guess.
 *
 * What it can serve is bounded by the row, not by the route: a share row
 * holds a ledger, a period and four booleans, and the report is recomputed
 * and redacted on every read. There is no route that lists shares, so a token
 * is not a way in to anything except the one card it names.
 */
const SHARED_TRIP_PREFIX = '/api/shared/trip/';

/**
 * Routes that carry an operator secret rather than a user.
 *
 * They are exempt from the user hook and are *not* unauthenticated: each one
 * checks the shared secret itself, and with no secret configured the route
 * refuses every caller rather than defaulting to open. They are listed here,
 * beside the public paths, so that the whole set of things the user hook does
 * not cover is readable in one place.
 */
const OPERATOR_PATHS = new Set([
  '/api/admin/backup',
  '/api/admin/funnel',
  '/api/billing/webhook',
  '/api/billing/stripe',
]);

/** Enough to reject a typo; anything stricter rejects real addresses. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface ServerOptions {
  readonly store: LedgerStore;
  /** Injected so tests and the demo are reproducible. */
  readonly today: () => IsoDate;
  readonly region?: Region;
  /**
   * Turns a question into a Report Spec. Defaults to the deterministic
   * template planner, which needs no credential; a `RouterPlanner` drops in
   * here once a provider key exists, and nothing else in the API changes.
   */
  readonly planner?: Planner;
  /**
   * Who is asking. Defaults to whatever the environment configures —
   * Supabase in production, local development tokens otherwise. Tests pass
   * their own so two users can exist without a Supabase project.
   */
  readonly verifier?: TokenVerifier;
  /**
   * The Gemini key, server-side only. Absent means the deterministic parser,
   * which is what the repository ships with and what the tests run against.
   */
  readonly geminiApiKey?: string | undefined;
  /** Injected so a test can answer for Gemini without a key or a network. */
  readonly fetch?: typeof fetch | undefined;
  /**
   * Errors and product events. Defaults to whatever the environment
   * configures, which is nothing at all in development. Never sees an amount,
   * a merchant or an email — see @kiwi/telemetry.
   */
  readonly telemetry?: Telemetry;
  /**
   * Where a receipt image is kept. Defaults to whatever the environment
   * configures, which is nowhere: NFR-S-04's "recognise without uploading" is
   * the default rather than an option.
   */
  readonly storage?: ReceiptStorage;
  /**
   * The ceiling on model spend. Defaults to the environment's limits over
   * this store. Past the cap, extraction falls back to the parser rather
   * than refusing: a capture still works, it is just read less well.
   */
  readonly budget?: BudgetGuard;
  /**
   * The base currency a brand-new account's first ledger gets, when the
   * account holder has not been asked yet. Defaults to KIWI_DEFAULT_CURRENCY,
   * and to USD when that is unset or not a currency code.
   *
   * This is a stopgap, not a feature: the first markets are the US, UK,
   * Canada and Australia, and a server-wide default cannot be right for all
   * of them. Asking during sign-up is the real answer (D-8 on the board).
   */
  readonly defaultCurrency?: string;
  /**
   * How mail leaves the building. Defaults to whatever the environment
   * configures, which is nothing at all until EMAIL_API_KEY and EMAIL_FROM
   * are both set — so the repository's default is a sender that delivers
   * nothing and says so, rather than one that pretends.
   */
  readonly email?: EmailSender;
  /**
   * Where the landing site lives. Only used to build links inside messages,
   * which is why it is here rather than read at the point of use: a link in
   * somebody's inbox outlives the deploy that sent it.
   */
  readonly siteUrl?: string;
  /**
   * The web Payment Links and the price ids behind them. Defaults to whatever
   * the environment configures, which is nothing: with no links, the web
   * cannot sell anything and says so, and the iPhone app is unaffected
   * because it sells through Apple.
   */
  readonly stripe?: StripeConfig;
  /**
   * Which experiments are running. Defaults to whatever KIWI_EXPERIMENTS
   * names, which is nothing: with the variable unset every account is on the
   * control arm, which is the behaviour that shipped before any of this
   * existed.
   */
  readonly experiments?: Running;
}

interface LedgerParams {
  ledgerId: string;
}

const csvCell = (value: unknown): string => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function buildServer(options: ServerOptions): FastifyInstance {
  const app = Fastify({ logger: false });
  const { store } = options;

  app.register(cors, { origin: true });

  /**
   * Keeps the exact bytes of a Stripe webhook body.
   *
   * A signature covers the body as sent. Parsing JSON and re-serialising it
   * reorders nothing in practice and changes whitespace in every case, so a
   * body that has been through `JSON.parse`/`JSON.stringify` will not verify
   * — the signature would fail for every genuine delivery and the route would
   * look like it was under attack.
   *
   * Replacing the default parser rather than adding one for a single route,
   * because Fastify resolves content-type parsers before it resolves routes.
   * Behaviour for every other route is unchanged: same JSON, same errors.
   */
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer' },
    (request, body: Buffer, done) => {
      const text = body.toString('utf8');
      if ((request.url.split('?')[0] ?? '') === '/api/billing/stripe') {
        request.rawBody = text;
      }
      if (text.trim() === '') {
        // What a bodyless POST sends. The handlers all read `request.body?.x`.
        done(null, null);
        return;
      }
      try {
        done(null, JSON.parse(text));
      } catch (cause) {
        done(cause instanceof Error ? cause : new Error('unreadable JSON'), undefined);
      }
    },
  );

  const planner: Planner = options.planner ?? new TemplatePlanner();
  const verifier: TokenVerifier = options.verifier ?? createVerifier();
  const telemetry: Telemetry = options.telemetry ?? telemetryFromEnv();
  const storage: ReceiptStorage = options.storage ?? storageFromEnv();
  const budget: BudgetGuard =
    options.budget ?? createBudgetGuard({ usage: store, limits: limitsFromEnv() });
  const stripe: StripeConfig = options.stripe ?? stripeConfigFromEnv();
  const mail: EmailSender = options.email ?? senderFromEnv();
  const siteUrl = options.siteUrl ?? process.env['KIWI_SITE_URL'] ?? `https://${BRAND.domain}`;
  const experiments: Running = options.experiments ?? runningFromEnv();

  // A name in KIWI_EXPERIMENTS that matches no experiment runs nothing. Said
  // out loud at boot, because the failure mode otherwise is an operator who
  // set a variable, saw no error, and reads a flat result as an answer for a
  // fortnight.
  for (const name of experiments.unknown) {
    app.log.warn(`KIWI_EXPERIMENTS names "${name}", which is not an experiment. Ignoring it.`);
  }

  /**
   * Send, and never let sending matter.
   *
   * Not awaited: somebody who submitted a form has done the thing they came
   * to do whether or not a provider in another country accepted a message a
   * second later, and a mail outage that becomes a sign-up outage is the
   * worse failure by a distance.
   *
   * The `.catch` is the part that earns its place. `httpSender` does not
   * throw, but `EmailSender` does not promise that, and an unhandled
   * rejection ends the process on Node by default — so an adapter somebody
   * writes next year could take the API down from a route that does not care
   * whether it worked. A test with a throwing sender is what found this.
   *
   * What is recorded is whether it went, and nothing else: an address in a
   * log is the one thing this layer must not add.
   */
  /**
   * Records a milestone, once per account.
   *
   * Called from the routes where the milestone actually happens rather than
   * from one place that guesses: "they captured something" is true at the
   * moment a transaction is written, and nowhere else can say so honestly.
   *
   * The day, not the timestamp — see the schema for why.
   */
  const reach = (userId: string, step: FunnelStep): void => {
    store.markFunnelStep(userId, step, options.today());
  };

  const sendMail = (message: EmailMessage, kind: string): void => {
    void mail
      .send(message)
      .then((result) => {
        if (!result.sent) void telemetry.capture('email_not_sent', { kind });
      })
      .catch(() => {
        void telemetry.capture('email_not_sent', { kind });
      });
  };

  /**
   * Validated here rather than trusted at the point of use. `createLedger`
   * does not check the code, so a typo in KIWI_DEFAULT_CURRENCY would not fail
   * — it would write a ledger whose base currency is nonsense, and surface
   * much later as a broken exponent or a refused conversion, a long way from
   * the variable that caused it (P-2).
   */
  const configuredCurrency = options.defaultCurrency ?? process.env['KIWI_DEFAULT_CURRENCY'];
  const baseCurrency = isCurrencyCode(configuredCurrency) ? configuredCurrency : 'USD';

  /**
   * Every request but `/health` carries a user, and every query below is
   * scoped to it (FR-ACC-02). Doing it in a hook rather than per route means
   * a new route is protected by default: forgetting the check is impossible,
   * because there is no check to forget.
   */
  app.addHook('onRequest', async (request, reply) => {
    const path = request.url.split('?')[0] ?? '';
    if (
      request.method === 'OPTIONS' ||
      PUBLIC_PATHS.has(path) ||
      OPERATOR_PATHS.has(path) ||
      path.startsWith('/api/waitlist/') ||
      // Read-only, and only ever one row, found by a token that is the whole
      // of the access control. Revoking is a different route and needs a user.
      (request.method === 'GET' && path.startsWith(SHARED_TRIP_PREFIX))
    ) {
      return;
    }
    try {
      // The CSV export is a link the browser follows on its own, so it cannot
      // carry a header. Only that one route accepts a token in the query
      // string, and only because the alternative is no export at all. Tokens
      // in URLs reach server logs and browser history: when sessions get
      // short-lived this should become a one-time download link.
      const token =
        path.endsWith('/export.csv') && request.headers.authorization === undefined
          ? String((request.query as { token?: unknown } | undefined)?.token ?? '')
          : bearerToken(request.headers.authorization);
      request.kiwiUser = await verifier.verify(token);
    } catch (error) {
      const authError =
        error instanceof AuthError ? error : new AuthError('invalid', 'Could not verify that token.');
      return reply.status(401).send({ error: `auth_${authError.code}`, message: authError.message });
    }
    return;
  });

  // Domain errors carry the status they deserve; everything else is a 500.
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof SpecValidationError) {
      return reply.status(422).send({ error: 'spec_invalid', violations: error.violations });
    }
    if (error instanceof DuplicateCaptureError) {
      return reply.status(409).send({ error: 'duplicate_capture', existingId: error.existingId });
    }
    if (error instanceof QuestionEmptyError) {
      return reply.status(400).send({ error: 'question_empty', message: error.message });
    }
    if (error instanceof AuthError) {
      return reply.status(401).send({ error: `auth_${error.code}`, message: error.message });
    }
    if (error instanceof LedgerInvariantError) {
      return reply.status(422).send({ error: error.code, message: error.message });
    }
    const statusCode = (error as { statusCode?: number }).statusCode;
    const message = error instanceof Error ? error.message : String(error);
    if (statusCode !== undefined && statusCode < 500) {
      return reply.status(statusCode).send({ error: 'bad_request', message });
    }
    app.log.error(error);
    // Reported, not awaited: a failing request must not wait on a telemetry
    // endpoint, and the error has already been handled.
    void telemetry.reportError(error, { route: request.routeOptions?.url ?? request.url, status: 500 });
    return reply.status(500).send({ error: 'internal', message });
  });

  function userOf(request: FastifyRequest): AuthUser {
    if (request.kiwiUser === undefined) {
      throw new AuthError('missing', 'This endpoint needs an Authorization header.');
    }
    return request.kiwiUser;
  }

  /**
   * What this caller is allowed to do, resolved from stored state.
   *
   * Never from anything the client sent. The app knows its own entitlement
   * and is the last thing that should be believed about it: the API is a
   * public HTTP surface with an MCP server on it, and Pro exists so that
   * people call it directly.
   */
  /**
   * The plan in force, after spending any held referral credit that is now
   * worth spending.
   *
   * Credit earned by a referrer who was paying at the time is *held* rather
   * than applied, because trial days running underneath a live subscription
   * expire in calendar time while the subscription covers everything they
   * grant — the gift would evaporate unseen. So it is spent here, at the
   * first read after the subscription stops covering them.
   *
   * This is a read that writes, which is not free: it is bounded (the
   * balance only ever falls), idempotent (`spent` never passes `granted`),
   * and the alternative is a scheduled job whose failure mode is a reward
   * nobody was told had not arrived.
   */
  function entitlementFor(userId: string): Entitlement {
    const nowIso = new Date().toISOString();
    const subscription = options.store.getSubscription(userId);

    const spend = creditToSpend({
      credit: options.store.referralCredit(userId),
      subscription,
      nowIso,
    });
    if (spend > 0) {
      options.store.saveSubscription(userId, extendTrial(subscription, spend, nowIso));
      options.store.spendReferralCredit(userId, spend);
      void telemetry.capture('referral_credit_spent', { days: spend }, userId);
      return entitlementOf(options.store.getSubscription(userId), nowIso);
    }

    return entitlementOf(subscription, nowIso);
  }

  /**
   * A month to whoever brought somebody who has now paid.
   *
   * Called from both webhooks, on the event that first says a real payment
   * happened. Everything that makes this safe is in the database rather than
   * here: `recordReferralPayout` has the payer as its primary key, so a
   * redelivered event — which both processors will send, out of order and
   * days late — finds the row already there and grants nothing.
   *
   * Granted as held days rather than applied straight to the trial, because
   * the referrer is quite likely paying too; `entitlementFor` spends them at
   * the first moment they are worth anything.
   */
  /**
   * Grants somebody days of Plus, applied or held as their state requires.
   *
   * Trial days handed to an account that a paid subscription is currently
   * covering expire in calendar time behind it, because the subscription
   * grants everything the trial would — so the reward evaporates and the only
   * sign is a message months later asking where it went. Whenever the
   * recipient is covered, the days are held instead, and `entitlementFor`
   * spends them at the first read after the cover stops.
   *
   * Returns whether the days were spent now or put aside, which is the
   * difference between two true sentences the API has to choose between.
   */
  function grantDays(userId: string, days: number): 'applied' | 'held' {
    if (days <= 0) return 'applied';

    const nowIso = new Date().toISOString();
    const subscription = store.getSubscription(userId);
    const spendable = creditToSpend({
      credit: { granted: days, spent: 0 },
      subscription,
      nowIso,
    });

    if (spendable === 0) {
      store.grantReferralCredit(userId, days);
      return 'held';
    }

    store.saveSubscription(userId, extendTrial(subscription, days, nowIso));
    return 'applied';
  }

  function payReferrerFor(payerId: string): void {
    const code = store.referralClaimedBy(payerId);
    const referrer = code === null ? null : store.userForReferralCode(code);

    const verdict = judgePaidReferral({
      payer: payerId,
      referrer,
      // Checked here only so the telemetry says why nothing was granted. The
      // insert below is what actually prevents a second payout.
      alreadyPaidOut: false,
      referrerDaysSoFar: giveAMonthDaysEarned(
        referrer === null ? 0 : store.countReferralPayouts(referrer),
      ),
    });
    if (!verdict.ok || referrer === null) {
      if (verdict.why === 'at-the-cap') {
        void telemetry.capture('referral_month_capped', {}, referrer ?? undefined);
      }
      return;
    }

    if (!store.recordReferralPayout(payerId, referrer, verdict.days)) return;
    const how = grantDays(referrer, verdict.days);
    void telemetry.capture('referral_month_granted', { days: verdict.days, how }, referrer);
  }

  /**
   * Refuses with 402 and the figures behind the refusal.
   *
   * 402 rather than 403: the request was understood and the caller is who
   * they say they are, there is simply a plan in the way. A client can tell
   * the two apart without parsing a message, which is what lets the app show
   * a paywall instead of an error.
   */
  function paymentRequired(allowance: { reason?: string; limit: number | null; used: number }) {
    const error = new Error(allowance.reason ?? 'Your plan does not include this.') as Error & {
      statusCode: number;
      limit: number | null;
      used: number;
    };
    error.statusCode = 402;
    error.limit = allowance.limit;
    error.used = allowance.used;
    return error;
  }

  function notFound(what: string): Error & { statusCode: number } {
    const error = new Error(what) as Error & { statusCode: number };
    error.statusCode = 404;
    return error;
  }

  /**
   * Somebody else's ledger is reported as missing rather than forbidden.
   * Telling an outsider that an id exists but is not theirs is already more
   * than they should learn from asking.
   */
  function requireLedger(ledgerId: string, request: FastifyRequest) {
    const ledger = store.getLedger(ledgerId, userOf(request).id);
    if (ledger === null) throw notFound(`No ledger ${ledgerId}.`);
    return ledger;
  }

  /** The same rule for a row reached by its own id rather than its ledger's. */
  function requireOwnTransaction(id: string, request: FastifyRequest): Transaction {
    const owner = store.ownerOfTransaction(id);
    if (owner === null || owner !== userOf(request).id) throw notFound('No such transaction.');
    const transaction = store.getTransaction(id);
    if (transaction === null) throw notFound('No such transaction.');
    return transaction;
  }

  function periodFromQuery(query: Record<string, unknown>): { from: IsoDate; to: IsoDate } {
    const from = typeof query['from'] === 'string' ? query['from'] : undefined;
    const to = typeof query['to'] === 'string' ? query['to'] : undefined;
    if (from !== undefined && to !== undefined) return makePeriod(from, to);
    return monthOf(options.today());
  }

  // -------------------------------------------------------------------------

  app.get('/health', async () => ({
    ok: true,
    today: options.today(),
    release: process.env['GIT_COMMIT'] ?? 'dev',
  }));

  /**
   * Take a backup now.
   *
   * Scheduled from outside this process, by .github/workflows/backup.yml, and
   * that is not a preference: Railway's Serverless mode judges the service
   * idle by its *outbound* traffic, so a timer in here would keep it awake
   * around the clock and turn a $5 plan into a metered one.
   *
   * The secret is compared in constant time. A plain `!==` leaks the length of
   * the matching prefix through how long it takes to fail, which against a
   * route anyone on the internet can call is a real way in, however slow.
   */
  app.post('/api/admin/backup', async (request, reply) => {
    const expected = process.env['KIWI_BACKUP_TOKEN'] ?? '';
    if (expected === '') {
      // Closed rather than open when unconfigured: a deployment that forgot
      // the secret must not expose a route that reads the whole database.
      return reply
        .status(503)
        .send({ error: 'backup_not_configured', message: 'No KIWI_BACKUP_TOKEN is set.' });
    }

    const offered = bearerToken(request.headers.authorization);
    const a = Buffer.from(offered);
    const b = Buffer.from(expected);
    const matches = a.length === b.length && timingSafeEqual(a, b);
    if (!matches) {
      return reply.status(401).send({ error: 'auth_invalid', message: 'Not the backup token.' });
    }

    const result = await runBackup({ store, storage, today: options.today() });
    return reply.status(result.ok ? 200 : 503).send(result);
  });

  /**
   * The funnel, counted here rather than in somebody else's dashboard.
   *
   * The only analytics question worth asking before launch: of the people who
   * arrive, how many record something, how many start a trial, how many pay.
   * PostHog is already wired in and already strips amounts and addresses, but
   * it is a service with a free tier and a retention window, and this is the
   * number the operator has to be able to read without logging in anywhere.
   *
   * What it returns holds no identifier of any kind. Counts, shares, a median
   * in days, and two tallies with anything below three answers folded into
   * "other" — a free-text answer given by one person can identify them, and
   * this report is the sort of thing that gets pasted into a message.
   *
   * Its own secret rather than the backup token. They are different powers:
   * the backup token reads every row in the database, and somebody who should
   * see conversion rates should not need that to see them.
   */
  app.get('/api/admin/funnel', async (request, reply) => {
    const expected = process.env['KIWI_ADMIN_TOKEN'] ?? '';
    if (expected === '') {
      return reply
        .status(503)
        .send({ error: 'admin_not_configured', message: 'No KIWI_ADMIN_TOKEN is set.' });
    }

    const offered = bearerToken(request.headers.authorization);
    const a = Buffer.from(offered);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return reply.status(401).send({ error: 'auth_invalid', message: 'Not the admin token.' });
    }

    const heardFrom: Record<string, number> = {};
    for (const row of store.onboardingAnswers('heard_from')) heardFrom[row.answer] = row.count;

    return {
      asOf: options.today(),
      funnel: funnelRows(store.funnelCounts()),
      daysToFirstCapture: {
        median: median(store.daysToFirstCapture()),
        accounts: store.daysToFirstCapture().length,
      },
      heardFrom: tally(heardFrom),
      // The experiments, as rates inside each arm, with a stopping rule that
      // was fixed before the numbers were visible. The split happens here
      // because it is a function of the account id, and the ids stop here:
      // what comes back is counts.
      experiments: EXPERIMENTS.map((experiment) => {
        const membership = new Map<string, string>();
        const signedUp = store.funnelMembers('signed_up');
        for (const userId of signedUp) {
          membership.set(userId, variantFor(experiment, userId, experiments));
        }
        // Each experiment is judged on the step it is trying to move: the
        // trial length on trial-start-to-paid, the paywall on
        // first-capture-to-trial-start. Measuring both against the same pair
        // would report one of them on a step it cannot influence.
        const pair =
          experiment.id === TRIAL_LENGTH.id
            ? (['trial_started', 'paid'] as const)
            : (['first_capture', 'trial_started'] as const);
        return resultOf({
          experiment,
          running: isRunning(experiments, experiment),
          membership,
          reached: new Set(store.funnelMembers(pair[0])),
          converted: new Set(store.funnelMembers(pair[1])),
        });
      }),
      waitlist: {
        total: store.waitlistSize(),
        bySource: tally(store.waitlistSources()),
      },
    };
  });

  /**
   * A new account's first ledger.
   *
   * Nothing else in the API ever created a ledger — only the demo seed did —
   * so a real signed-in user saw an empty list and no way out of it, which the
   * web app rendered as "no ledger yet". The first GET now makes one.
   *
   * A GET that writes is not ideal, and it is deliberate: it is the one
   * request every client makes first, and the alternative is every client
   * having to know to POST before it can read. It writes at most once, only
   * into an empty list, and `listLedgers` and `createLedger` are both
   * synchronous, so inside one Node process nothing can interleave between
   * them. That last clause stops being true the day this runs on Postgres or
   * more than one replica, where it needs the ledger's own uniqueness
   * constraint instead.
   */
  app.get('/api/ledgers', async (request) => {
    const owner = userOf(request).id;
    const ledgers = store.listLedgers(owner);
    if (ledgers.length > 0) return { ledgers };

    const ledger = store.createLedger({ name: 'My ledger', baseCurrency, ownerId: owner });

    // And an account to record into. A ledger with categories and no account
    // looks complete and is not: every transaction needs one, so the capture
    // bar has nothing to post to and a new user's first act — recording
    // something — is the one thing they cannot do.
    store.createAccount({
      ledgerId: ledger.id,
      name: 'Everyday',
      type: 'cash',
      currency: ledger.baseCurrency,
      openingBalanceMinor: 0,
    });

    return { ledgers: [ledger] };
  });

  app.get<{ Params: LedgerParams }>('/api/ledgers/:ledgerId', async (request) => {
    const ledger = requireLedger(request.params.ledgerId, request);
    return {
      ledger,
      accounts: store.listAccounts(ledger.id),
      budgets: store.listBudgets(ledger.id),
      pendingCount: store.listTransactions(ledger.id, { status: 'pending_review', limit: 500 }).length,
    };
  });

  app.get<{ Params: LedgerParams }>('/api/ledgers/:ledgerId/categories', async (request) => {
    requireLedger(request.params.ledgerId, request);
    return { categories: store.listCategories(request.params.ledgerId) };
  });

  app.get<{ Params: LedgerParams; Querystring: Record<string, string> }>(
    '/api/ledgers/:ledgerId/transactions',
    async (request) => {
      requireLedger(request.params.ledgerId, request);
      const { from, to, status, limit } = request.query;
      return {
        transactions: store.listTransactions(request.params.ledgerId, {
          ...(from !== undefined ? { from } : {}),
          ...(to !== undefined ? { to } : {}),
          ...(status === 'pending_review' || status === 'confirmed' ? { status } : {}),
          limit: limit !== undefined ? Number(limit) : 200,
        }),
      };
    },
  );

  app.post<{ Params: LedgerParams; Body: Omit<NewTransaction, 'ledgerId'> }>(
    '/api/ledgers/:ledgerId/transactions',
    async (request, reply) => {
      requireLedger(request.params.ledgerId, request);
      const body = request.body;

      // A rule hit is the fast path: no model, no cost, no latency.
      const categoryId =
        body.categoryId ??
        store.applyRules(request.params.ledgerId, {
          merchantName: body.merchantName ?? null,
          note: body.note ?? null,
        });

      const created = store.createTransaction({
        ...body,
        ledgerId: request.params.ledgerId,
        categoryId,
      });
      reach(userOf(request).id, 'first_capture');
      return reply.status(201).send({ transaction: created });
    },
  );

  app.patch<{ Params: { id: string }; Body: Partial<Transaction> }>(
    '/api/transactions/:id',
    async (request) => {
      const current = requireOwnTransaction(request.params.id, request);

      const patch = request.body;
      const updated = store.updateTransaction(request.params.id, patch);

      // A correction is worth more than the one row it fixes: it becomes the
      // rule that keeps the same merchant off the model next time (FR-LED-10).
      if (
        patch.categoryId != null &&
        patch.categoryId !== current.categoryId &&
        updated.merchantName !== null
      ) {
        store.learnRule({
          ledgerId: updated.ledgerId,
          matchType: 'merchant_exact',
          pattern: updated.merchantName,
          categoryId: patch.categoryId,
        });
      }

      return { transaction: updated };
    },
  );

  app.delete<{ Params: { id: string } }>('/api/transactions/:id', async (request) => {
    requireOwnTransaction(request.params.id, request);
    store.softDeleteTransaction(request.params.id);
    return { ok: true, recoverable: true };
  });

  app.post<{ Params: { id: string } }>('/api/transactions/:id/restore', async (request) => {
    // A soft-deleted row is still the owner's, so ownership resolves normally.
    requireOwnTransaction(request.params.id, request);
    store.restoreTransaction(request.params.id);
    return { ok: true };
  });

  /** Everything behind one figure (FR-ANA-05, FR-CAP-09). */
  app.get<{ Params: { id: string } }>('/api/transactions/:id/trace', async (request) => {
    const transaction = requireOwnTransaction(request.params.id, request);
    return {
      transaction,
      provenance:
        transaction.provenanceId === null ? null : store.getProvenance(transaction.provenanceId),
    };
  });

  /**
   * Drilling into a figure. The ids come from a fact set the caller was
   * given, but they arrive from a client, so each one is checked rather than
   * trusted: an id that is not theirs is dropped, not refused, because a
   * refusal would confirm it exists.
   */
  app.post<{ Body: { ids: string[] } }>('/api/transactions/lookup', async (request) => {
    const userId = userOf(request).id;
    const owned = new Map<string, boolean>();
    return {
      transactions: store.getTransactions(request.body.ids ?? []).filter((transaction) => {
        let isOwner = owned.get(transaction.ledgerId);
        if (isOwner === undefined) {
          isOwner = store.ownerOfLedger(transaction.ledgerId) === userId;
          owned.set(transaction.ledgerId, isOwner);
        }
        return isOwner;
      }),
    };
  });

  // -------------------------------------------------------------------------
  // Metrics and reports
  // -------------------------------------------------------------------------

  app.get('/api/metrics', async () => ({ metrics: defaultRegistry.catalogue() }));

  app.get('/api/reports', async () => ({
    standard: STANDARD_REPORTS.map(({ id, title, description }) => ({ id, title, description })),
    pending: PENDING_REPORTS,
  }));

  app.post<{ Params: LedgerParams; Body: unknown }>(
    '/api/ledgers/:ledgerId/reports/run',
    async (request) => {
      requireLedger(request.params.ledgerId, request);
      const factSet = executeSpec(request.body, {
        snapshot: store.loadSnapshot(request.params.ledgerId),
        today: options.today(),
      });
      return { factSet };
    },
  );

  // -------------------------------------------------------------------------
  // Trips, and the cards people share
  // -------------------------------------------------------------------------

  /**
   * Parses the body of a trip request.
   *
   * Returns a message rather than throwing, because every failure here is
   * something the person typed and can fix, and a 400 that says which field
   * is wrong is the difference between a correction and a support message.
   */
  function readTrip(body: {
    name?: unknown;
    from?: unknown;
    to?: unknown;
    show?: ShareOptions;
  } | undefined): { name: string; from: IsoDate; to: IsoDate; show: ShareOptions } | string {
    const from = String(body?.from ?? '');
    const to = String(body?.to ?? '');
    if (!isIsoDate(from) || !isIsoDate(to)) {
      return 'Send "from" and "to" as calendar dates, YYYY-MM-DD.';
    }
    if (from > to) return 'The trip ends before it starts.';
    // A century of trip is not a trip, and recomputing one on every read of a
    // public URL is a way to make the server do arbitrary work for a stranger.
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
    if (days > 366) return 'A trip can be at most a year.';

    const name = String(body?.name ?? '').trim().slice(0, 80);
    if (name === '') return 'Give the trip a name.';

    return { name, from, to, show: body?.show ?? {} };
  }

  /** Runs the trip metrics over a period and shapes the card. */
  function cardFor(input: {
    ledgerId: string;
    name: string;
    from: IsoDate;
    to: IsoDate;
    show: ShareOptions;
  }) {
    const trip = { name: input.name, period: makePeriod(input.from, input.to) };
    const resolved = shareOptions(input.show);

    // Merchants are only computed when they are allowed out. Not an
    // optimisation: a figure that is never asked for is a figure that cannot
    // be left in a response by a later edit.
    const metrics = resolved.merchants ? [...TRIP_METRICS, 'top_merchants'] : [...TRIP_METRICS];

    const facts = runMetrics(metrics, {
      snapshot: store.loadSnapshot(input.ledgerId),
      period: trip.period,
      today: options.today(),
    });

    return tripReport({ trip, facts, options: resolved });
  }

  /**
   * A trip, for the person whose ledger it is.
   *
   * Full detail, because it is their own screen and withholding their own
   * merchants from them would be theatre. The redaction is about what leaves.
   */
  app.post<{ Params: LedgerParams; Body: Parameters<typeof readTrip>[0] }>(
    '/api/ledgers/:ledgerId/trip',
    async (request, reply) => {
      requireLedger(request.params.ledgerId, request);
      const parsed = readTrip(request.body);
      if (typeof parsed === 'string') {
        return reply.status(400).send({ error: 'invalid_trip', message: parsed });
      }

      const report = cardFor({ ledgerId: request.params.ledgerId, ...parsed, show: FULL_DETAIL });
      return { report, text: tripText(report) };
    },
  );

  /**
   * Publishes a card at a URL anybody can open.
   *
   * The response carries `reveals`: one plain sentence per thing the card
   * discloses, computed from the options actually stored. A person is about to
   * decide whether to post this, and "unsafe" is not a decision they can make
   * — "it says your home was empty from the 3rd to the 11th" is.
   */
  app.post<{ Params: LedgerParams; Body: Parameters<typeof readTrip>[0] }>(
    '/api/ledgers/:ledgerId/trip/share',
    async (request, reply) => {
      requireLedger(request.params.ledgerId, request);
      const user = userOf(request);
      const parsed = readTrip(request.body);
      if (typeof parsed === 'string') {
        return reply.status(400).send({ error: 'invalid_trip', message: parsed });
      }

      const resolved = shareOptions(parsed.show);
      // 24 bytes, URL-safe: the token is the whole of the access control, so
      // it is generated here rather than in the store, which has no business
      // deciding how much entropy a public URL needs.
      const token = randomBytes(24).toString('base64url');

      store.createTripShare({
        token,
        userId: user.id,
        ledgerId: request.params.ledgerId,
        name: parsed.name,
        from: parsed.from,
        to: parsed.to,
        showTitle: resolved.title,
        showDates: resolved.dates,
        showMerchants: resolved.merchants,
        showCategories: resolved.categories,
      });

      const report = cardFor({ ledgerId: request.params.ledgerId, ...parsed });
      void telemetry.capture('trip_shared', { ...resolved }, user.id);

      return reply.status(201).send({
        token,
        // A query rather than a path segment, because the landing site is
        // static: one built page reads the token, like /unsubscribe/ does.
        url: `${siteUrl}/t/?c=${token}`,
        card: `${siteUrl}/api/shared/trip/${token}.svg`,
        reveals: whatThisReveals(report),
        report,
      });
    },
  );

  /** Every card this account has published, revoked ones included. */
  app.get('/api/trip/shares', async (request) => {
    const user = userOf(request);
    return {
      shares: store.tripSharesOf(user.id).map((share) => ({
        token: share.token,
        name: share.name,
        from: share.from,
        to: share.to,
        createdAt: share.createdAt,
        revokedAt: share.revokedAt,
        shows: {
          title: share.showTitle,
          dates: share.showDates,
          merchants: share.showMerchants,
          categories: share.showCategories,
        },
      })),
    };
  });

  /**
   * Withdraws a card.
   *
   * Reported as missing when it is not this account's, like everything else
   * reached by an id that might not be yours.
   */
  app.delete<{ Params: { token: string } }>(
    '/api/shared/trip/:token',
    async (request, reply) => {
      const user = userOf(request);
      if (!store.revokeTripShare(user.id, request.params.token)) {
        return reply.status(404).send({ error: 'not_found', message: 'No such shared card.' });
      }
      return { ok: true, revoked: request.params.token };
    },
  );

  /**
   * The public card.
   *
   * No user, no ledger id in the response, no transaction ids, and nothing the
   * stored options did not allow. The figures are recomputed from the ledger
   * on every read, so a card cannot outlive a correction to the transactions
   * behind it — and a revoked one is reported as absent rather than as
   * revoked, because "this existed and was withdrawn" is a fact about the
   * person who withdrew it.
   *
   * `.svg` on the end serves the image. One route rather than two so that the
   * token is resolved and the report is built in exactly one place: two
   * resolutions is two chances for one of them to forget the redaction.
   */
  app.get<{ Params: { token: string } }>(
    '/api/shared/trip/:token',
    async (request, reply) => {
      const asImage = request.params.token.endsWith('.svg');
      const token = asImage ? request.params.token.slice(0, -4) : request.params.token;

      const share = store.tripShare(token);
      if (share === null) {
        return reply.status(404).send({ error: 'not_found', message: 'No such shared card.' });
      }

      const report = cardFor({
        ledgerId: share.ledgerId,
        name: share.name,
        from: share.from,
        to: share.to,
        show: {
          title: share.showTitle,
          dates: share.showDates,
          merchants: share.showMerchants,
          categories: share.showCategories,
        },
      });

      // Cached briefly and privately. A shared card is posted into messaging
      // apps that prefetch links, and a long public cache would keep serving a
      // card after it was revoked.
      void reply.header('cache-control', 'private, max-age=60');

      if (asImage) {
        return reply
          .header('content-type', 'image/svg+xml; charset=utf-8')
          .send(tripSvg(report, { brand: BRAND.domain }));
      }

      return { report, text: tripText(report) };
    },
  );

  app.post<{ Params: LedgerParams; Body: unknown }>(
    '/api/ledgers/:ledgerId/reports/validate',
    async (request) => ({ violations: validateSpec(request.body) }),
  );

  app.get<{ Params: LedgerParams & { reportId: string }; Querystring: Record<string, string> }>(
    '/api/ledgers/:ledgerId/reports/:reportId',
    async (request, reply) => {
      const ledger = requireLedger(request.params.ledgerId, request);
      const report = standardReport(request.params.reportId);
      if (report === undefined) {
        return reply.status(404).send({
          error: 'unknown_report',
          available: STANDARD_REPORTS.map((r) => r.id),
          pending: PENDING_REPORTS,
        });
      }

      const window = periodFromQuery(request.query);
      const spec = report.build(window, ledger.baseCurrency);
      const factSet = executeSpec(spec, {
        snapshot: store.loadSnapshot(ledger.id),
        today: options.today(),
      });
      return { report: { id: report.id, title: report.title }, spec, factSet };
    },
  );

  /**
   * A report packaged as an Agent Skill (FR-OPN-02/03). Returns the file map
   * rather than an archive, so the client can show it before saving it.
   */
  app.get<{ Params: LedgerParams & { reportId: string } }>(
    '/api/ledgers/:ledgerId/reports/:reportId/skill',
    async (request, reply) => {
      const ledger = requireLedger(request.params.ledgerId, request);
      const report = standardReport(request.params.reportId);
      // A saved report is reached by its own id, so it needs the same
      // ownership check a transaction does.
      const saved =
        report === undefined &&
        store.ownerOfSavedReport(request.params.reportId) === userOf(request).id
          ? store.getSavedReport(request.params.reportId)
          : null;

      if (report === undefined && saved === null) {
        return reply.status(404).send({ error: 'unknown_report' });
      }

      const name = report?.title ?? saved?.name ?? 'Report';
      const spec =
        report === undefined
          ? parseSpec(saved?.spec)
          : report.build(monthOf(options.today()), ledger.baseCurrency);

      return {
        bundle: exportReportAsSkill(name, spec, { ledgerName: ledger.name }),
      };
    },
  );

  /**
   * A question in plain language, planned and run in one round trip
   * (FR-ANA-07).
   *
   * The answer carries the spec as well as the figures, deliberately: the
   * user can see which figures were chosen and why before reading a single
   * number, and can save the spec to re-run next month. Nothing here computes
   * anything — the planner picks metrics, the engine runs them.
   */
  app.post<{ Params: LedgerParams; Body: { question?: string } }>(
    '/api/ledgers/:ledgerId/reports/plan',
    async (request) => {
      const ledger = requireLedger(request.params.ledgerId, request);
      const snapshot = store.loadSnapshot(ledger.id);

      const plan = await planner.plan(request.body?.question ?? '', {
        today: options.today(),
        baseCurrency: ledger.baseCurrency,
        categories: snapshot.categories.map(({ id, name }) => ({ id, name })),
        currencies: [...new Set(snapshot.accounts.map((account) => account.currency))],
      });

      const factSet = executeSpec(plan.spec, { snapshot, today: options.today() });

      void telemetry.capture(
        'report_planned',
        { source: plan.source, template: plan.template ?? 'none', confidence: plan.confidence },
        userOf(request).id,
      );

      return { plan, factSet };
    },
  );

  // -------------------------------------------------------------------------
  // The account, and what it is allowed to do
  // -------------------------------------------------------------------------

  /**
   * The plan in force, the limits with it, and how much is left.
   *
   * One route so that the paywall, the capture bar and the settings screen
   * all read the same figures the server will enforce. A client that computes
   * "3 left" itself will eventually disagree with the server, and the user
   * will meet that disagreement as a refusal in the middle of recording
   * something.
   */
  app.get('/api/account', async (request) => {
    const user = userOf(request);
    reach(user.id, 'signed_up');
    const entitlement = entitlementFor(user.id);
    const capturesUsed = store.modelCapturesThisMonth(user.id, monthKey(options.today()));

    return {
      plan: entitlement.plan,
      // Whether the one onboarding question has been answered. Reported by the
      // server so the app does not keep a flag of its own, which would ask
      // again on a new device and never ask again after a reinstall.
      onboarded: store.hasOnboardingAnswer(user.id, 'heard_from'),
      onTrial: entitlement.onTrial,
      trialDaysLeft: entitlement.trialDaysLeft,
      lapsed: entitlement.lapsed,
      limits: entitlement.limits,
      usage: {
        aiCapturesThisMonth: capturesUsed,
        aiCapturesRemaining:
          entitlement.limits.aiCapturesPerMonth === null
            ? null
            : Math.max(0, entitlement.limits.aiCapturesPerMonth - capturesUsed),
      },
      referral: {
        // Created on first read, which is this call: most accounts never
        // share a code, and a row at sign-up for a feature most people ignore
        // is a row for nothing.
        code: store.referralCodeFor(user.id),
        claims: store.countReferralClaims(store.referralCodeFor(user.id)),
        daysEarned: referralDaysEarned(store.countReferralClaims(store.referralCodeFor(user.id))),
        // What one referral is worth, so no client hard-codes the number.
        days: REFERRAL_DAYS,
        maxDays: REFERRAL_MAX_DAYS,
        claimed: store.referralClaimedBy(user.id) !== null,
        // The second reward: a month of Plus for each referred friend who
        // goes on to pay.
        payingFriends: store.countReferralPayouts(user.id),
        monthDays: GIVE_A_MONTH_DAYS,
        monthMaxDays: GIVE_A_MONTH_MAX_DAYS,
        // Granted, and not yet turned into trial time — which is what a
        // month earned while the referrer is themselves paying looks like.
        // Shown, because a balance a person cannot see is a reward they will
        // assume never arrived and will write in about.
        heldDays: creditBalance(store.referralCredit(user.id)),
      },
      // Which arm this account is in, for every experiment, running or not.
      // The client reads it rather than deciding for itself: two clients
      // splitting the same population two ways is a result nobody can read.
      experiments: variantsFor(user.id, experiments),
      // Where the ask goes and how soon it may come back. Derived from the
      // paywall arm here so neither app hard-codes a number that the other
      // one gets different.
      paywall: paywallPolicyFor(variantFor(PAYWALL, user.id, experiments)),
      // Which plans can be bought on the web at all. Empty until Payment
      // Links are configured, and the app reads it rather than guessing.
      webCheckout: webPlansAvailable(stripe),
      // The price list, so the paywall is never a second copy of it.
      plans: PLANS,
      foundingYear: FOUNDING_YEAR,
      trialDays: TRIAL_DAYS,
    };
  });

  /**
   * Starts the trial.
   *
   * Idempotent: a reinstall, a second device and a double tap all arrive
   * here, and each gets back the trial they already have rather than a fresh
   * fourteen days or an error.
   */
  app.post('/api/account/trial', async (request) => {
    const user = userOf(request);
    // The length is read once, here, and stored as a date. Turning the
    // trial-length experiment on tomorrow cannot shorten a trial running
    // today, and turning it off cannot lengthen one.
    const days = trialDaysFor(variantFor(TRIAL_LENGTH, user.id, experiments));
    const result = store.startTrialOnce(user.id, trialEndingAt(new Date().toISOString(), days));
    if (result.started) {
      reach(user.id, 'trial_started');
      void telemetry.capture('trial_started', {}, user.id);
    }
    return { ...result, trialDays: days, entitlement: entitlementFor(user.id) };
  });

  /**
   * Onboarding: the two things worth asking before anybody has used anything.
   *
   * The base currency, because a server-wide default cannot be right for the
   * US, the UK, Canada and Australia at once, and getting it wrong means
   * every figure the new user sees is labelled in a currency they do not
   * think in. And where they heard about the product, because it is the only
   * question whose answer changes what gets built next and it cannot be
   * recovered later — nobody remembers in March.
   *
   * Both are optional. Somebody who skips the question gets a working ledger.
   */
  app.post<{ Body: { baseCurrency?: string; heardFrom?: string } }>(
    '/api/account/onboarding',
    async (request, reply) => {
      const user = userOf(request);
      const answers: { baseCurrency?: string; heardFrom?: string } = {};

      const offered = request.body?.baseCurrency;
      if (offered !== undefined) {
        const currency = String(offered).toUpperCase();
        if (!isCurrencyCode(currency)) {
          return reply.status(400).send({
            error: 'invalid_currency',
            message: `${offered} is not a three-letter currency code.`,
          });
        }

        const first = store.listLedgers(user.id)[0];
        if (first === undefined) {
          return reply.status(404).send({
            error: 'no_ledger',
            message: 'There is no ledger to set a currency on yet.',
          });
        }

        try {
          store.setLedgerBaseCurrency(first.id, currency);
          answers.baseCurrency = currency;
        } catch (cause) {
          if (cause instanceof LedgerNotEmptyError) {
            // 409 rather than 400: the request was well formed and would have
            // been fine yesterday. The app can offer a new ledger, which is
            // the only honest way to change this after the fact.
            return reply.status(409).send({
              error: 'ledger_not_empty',
              message: cause.message,
              transactions: cause.transactions,
            });
          }
          throw cause;
        }
      }

      // Free text, from a signed-in user, read back only as a count. Clamped
      // rather than truncated for the same reason as the waitlist's source: a
      // trimmed answer passes every check and means nothing.
      const heard = request.body?.heardFrom;
      if (typeof heard === 'string' && heard.trim() !== '' && heard.length <= 120) {
        store.recordOnboardingAnswer(user.id, 'heard_from', heard.trim());
        answers.heardFrom = heard.trim();
      }

      return { ok: true, ...answers };
    },
  );

  /**
   * Deleting the account, for real (FR-ACC-03).
   *
   * App Review requires this to exist in the app for anything that can create
   * an account, and it has to delete rather than deactivate. So it is a hard
   * delete of every row belonging to the user — not the soft delete a single
   * transaction gets, because a `deleted_at` column is not what somebody
   * asking to be forgotten is asking for.
   *
   * It requires the word in the body. A DELETE that fires on a mistyped URL
   * and takes a year of somebody's records with it is not recoverable, and a
   * confirmation the client could skip is not a confirmation.
   *
   * What it cannot do is delete the Supabase identity, which lives in a
   * system this service has no admin credential for. The response says so
   * rather than implying everything is gone: the sign-in still exists, with
   * nothing behind it.
   */
  app.delete<{ Body: { confirm?: string } }>('/api/account', async (request, reply) => {
    const user = userOf(request);

    if (request.body?.confirm !== 'delete my account') {
      return reply.status(400).send({
        error: 'confirmation_required',
        message: 'Send {"confirm": "delete my account"} to go ahead. This cannot be undone.',
      });
    }

    const gone = store.deleteEverythingOwnedBy(user.id);

    // Sent after the rows are gone, to an address this service does not hold:
    // it comes from the identity provider's token, which is why a deletion
    // can be acknowledged without keeping an email on file to acknowledge it
    // to. Apple's private relay and local development tokens both carry no
    // address, and then there is nobody to tell.
    if (user.email !== null) sendMail(accountDeleted({ to: user.email }), 'account-deleted');

    // No counts and no identifiers: a deletion event that records how much
    // was deleted is a record of the person who asked to have none.
    void telemetry.capture('account_deleted', {}, user.id);

    return {
      ok: true,
      deleted: gone,
      signInRemains: true,
      message:
        'Everything in your ledger is gone and cannot be recovered. Your sign-in itself is ' +
        'held by the identity provider; remove it there to finish.',
    };
  });

  /**
   * What RevenueCat says was bought.
   *
   * Authenticated with a shared secret rather than a user token, because the
   * caller is a service. With no secret configured the route refuses every
   * caller: defaulting to open would mean anybody could grant themselves Pro
   * with one request, which is the whole reason the app is never asked what
   * plan it is on.
   */
  app.post('/api/billing/webhook', async (request, reply) => {
    const expected = process.env['REVENUECAT_WEBHOOK_SECRET'] ?? '';
    if (expected === '') {
      return reply.status(503).send({
        error: 'billing_not_configured',
        message: 'No REVENUECAT_WEBHOOK_SECRET is set, so purchases cannot be verified.',
      });
    }

    const offered = (request.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const a = Buffer.from(offered);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return reply.status(401).send({ error: 'unauthorized' });
    }

    const event = parseWebhook(request.body);
    if (event === null) {
      return reply.status(400).send({ error: 'unreadable_event' });
    }
    if (!isMeaningful(event)) {
      // Acknowledged, not acted on. Returning an error would make RevenueCat
      // retry an event that will never mean anything.
      return { ok: true, applied: false, type: event.type };
    }

    const existing = store.getSubscription(event.appUserId);
    const updated = subscriptionFrom(event, existing);
    store.saveSubscription(event.appUserId, updated);
    if (updated.plan !== 'free' && !event.isTrial) {
      reach(event.appUserId, 'paid');
      payReferrerFor(event.appUserId);
    }

    // No amounts and no identifiers beyond the user's own id: telemetry never
    // sees what somebody paid.
    void telemetry.capture('subscription_changed', { type: event.type }, event.appUserId);

    return { ok: true, applied: true, type: event.type };
  });

  /**
   * Where to go to buy this plan on the web.
   *
   * A Payment Link with the account id appended, and no more than that: no
   * Stripe API key is held here, nothing is created on their side, and this
   * route makes no network call. The id in the query string is the account id
   * and nothing else — it travels through a URL, a third party's dashboard
   * and their logs, so an email in it would be an email in all three.
   *
   * 503 rather than 404 when nothing is configured, because the plan exists
   * and the shop does not: the app can then say "not on the web yet" instead
   * of "no such plan".
   */
  app.get<{ Querystring: { plan?: string; cadence?: string } }>(
    '/api/billing/checkout',
    async (request, reply) => {
      const user = userOf(request);
      const plan = request.query.plan === 'pro' ? 'pro' : ('plus' as PlanId);
      const cadence: Cadence = request.query.cadence === 'monthly' ? 'monthly' : 'yearly';

      const url = checkoutUrl(stripe, plan, cadence, user.id);
      if (url === null) {
        return reply.status(503).send({
          error: 'web_checkout_unavailable',
          message: 'Nothing is on sale on the web yet. The iPhone app sells through Apple.',
          available: webPlansAvailable(stripe),
        });
      }

      void telemetry.capture('checkout_opened', { plan, cadence }, user.id);
      return { url, plan, cadence };
    },
  );

  /**
   * What Stripe says was bought.
   *
   * Two events, and neither is enough on its own: the completed checkout
   * carries the account id and no price, the subscription carries the price
   * and no account id, and both carry the customer. So the first records the
   * customer-to-account link and the second resolves through it.
   *
   * They can arrive in either order. When a subscription event names a
   * customer this service has never seen, the answer is 409 rather than 200:
   * Stripe retries a non-2xx with backoff, and by the next attempt the
   * checkout will have landed. Swallowing it would silently lose a purchase
   * somebody paid for, which is the one failure here that costs money.
   *
   * With no signing secret set the route refuses every caller. An open
   * billing webhook is a free Pro subscription for anyone who finds it.
   */
  app.post('/api/billing/stripe', async (request, reply) => {
    const secret = process.env['STRIPE_WEBHOOK_SECRET'] ?? '';
    if (secret === '') {
      return reply.status(503).send({
        error: 'billing_not_configured',
        message: 'No STRIPE_WEBHOOK_SECRET is set, so purchases cannot be verified.',
      });
    }

    const verdict = verifyStripeSignature(
      request.rawBody ?? '',
      String(request.headers['stripe-signature'] ?? ''),
      secret,
    );
    if (!verdict.ok) {
      // The reason goes in the response, not a log line with the body in it:
      // it is useful to whoever is configuring the endpoint and reveals
      // nothing, because they already hold the secret or they do not.
      return reply.status(401).send({ error: 'bad_signature', message: verdict.why });
    }

    const event = parseStripeEvent(request.body);
    if (event === null) return reply.status(400).send({ error: 'unreadable_event' });
    if (!isMeaningfulStripeEvent(event)) {
      return { ok: true, applied: false, type: event.type };
    }
    if (event.customerId === null) {
      return { ok: true, applied: false, type: event.type, why: 'no customer on the event' };
    }

    if (event.kind === 'checkout-completed') {
      if (event.userId === null) {
        // A Payment Link opened without the id appended — somebody who found
        // the bare link. There is no account to credit and no way to find
        // one, so it is recorded and not acted on.
        void telemetry.capture('checkout_unattributed', {});
        return { ok: true, applied: false, type: event.type, why: 'no client_reference_id' };
      }
      store.linkBillingCustomer('stripe', event.customerId, event.userId);
      return { ok: true, applied: true, type: event.type };
    }

    const userId = store.userForBillingCustomer('stripe', event.customerId);
    if (userId === null) {
      return reply.status(409).send({
        error: 'customer_not_linked',
        message: 'This customer has no account yet. Retry after the checkout event.',
      });
    }

    const updated = subscriptionFromStripe(event, stripe, store.getSubscription(userId));
    store.saveSubscription(userId, updated);
    if (updated.plan !== 'free' && event.status !== 'trialing') {
      reach(userId, 'paid');
      payReferrerFor(userId);
    }

    void telemetry.capture('subscription_changed', { type: event.type }, userId);
    return { ok: true, applied: true, type: event.type };
  });

  /**
   * Claim somebody's referral code.
   *
   * Both sides get trial days, which is the only reward this product can give
   * away honestly before it has revenue — see @kiwi/pricing's referral
   * module for why the cap is the whole of the anti-abuse story.
   *
   * The refusals are told apart on purpose. "That code does not exist" and
   * "that is your own code" are different mistakes, and a person who mistyped
   * should be told to check rather than left guessing.
   */
  app.post<{ Body: { code?: string } }>('/api/account/referral', async (request, reply) => {
    const user = userOf(request);
    const code = (request.body?.code ?? '').trim().toUpperCase();
    if (code === '') {
      return reply.status(400).send({ error: 'no_code', message: 'Send a code to claim.' });
    }

    const referrer = store.userForReferralCode(code);
    const outcome = judgeReferral({
      claimant: user.id,
      referrer,
      alreadyClaimed: store.referralClaimedBy(user.id) !== null,
      referrerClaims: store.countReferralClaims(code),
    });

    if (!outcome.ok) {
      return reply.status(400).send({
        error: outcome.why,
        message:
          outcome.why === 'unknown-code'
            ? 'No such code. Check it against the one you were sent.'
            : outcome.why === 'your-own-code'
              ? 'That is your own code. Send it to somebody else.'
              : 'This account has already used a referral code.',
      });
    }

    // Recorded before anything is granted: the row is what makes "once, ever"
    // true, and a reward granted before it would be granted twice by two
    // requests arriving together.
    if (!store.recordReferralClaim(user.id, code)) {
      return reply.status(400).send({
        error: 'already-claimed',
        message: 'This account has already used a referral code.',
      });
    }

    // Both sides through the same helper, which holds the days rather than
    // applying them when the recipient is already subscribed. That matters
    // most for the referrer: somebody paying for Plus who invites a friend
    // was, before this, handed trial days that expired unnoticed underneath
    // the subscription they were paying for.
    const applied = grantDays(user.id, outcome.days);
    if (outcome.referrerDays > 0 && referrer !== null) {
      grantDays(referrer, outcome.referrerDays);
    }

    // However it began. A trial that started because somebody was invited is
    // the same step as one that started from the paywall, and counting only
    // the paywall would make the referral scheme look like it did nothing.
    reach(user.id, 'trial_started');
    void telemetry.capture('referral_claimed', { days: outcome.days }, user.id);

    return {
      ok: true,
      days: outcome.days,
      held: applied === 'held',
      message:
        applied === 'held'
          ? `${outcome.days} days of ${planById(TRIAL_GRANTS).name} are yours — they start when your subscription ends, so none of them go to waste.`
          : `${outcome.days} days of ${planById(TRIAL_GRANTS).name} added to your trial.`,
    };
  });

  /** Reports the user, or their own AI over MCP, has saved (FR-ANA-08). */
  app.get<{ Params: LedgerParams }>('/api/ledgers/:ledgerId/saved-reports', async (request) => {
    requireLedger(request.params.ledgerId, request);
    return { reports: store.listSavedReports(request.params.ledgerId) };
  });

  app.post<{ Params: LedgerParams; Body: { name: string; spec: unknown } }>(
    '/api/ledgers/:ledgerId/saved-reports',
    async (request, reply) => {
      requireLedger(request.params.ledgerId, request);
      const spec = parseSpec(request.body.spec);
      const saved = store.saveReport({
        ledgerId: request.params.ledgerId,
        name: request.body.name,
        spec,
        createdBy: 'user',
      });
      return reply.status(201).send({ report: saved });
    },
  );

  /**
   * What an outside AI has read, in the owner's words (FR-OPN-07).
   * This is the page that makes an MCP connection something a person can
   * supervise rather than something they have to trust.
   */
  app.get<{ Params: LedgerParams }>('/api/ledgers/:ledgerId/mcp-access', async (request) => {
    requireLedger(request.params.ledgerId, request);
    return { entries: store.listMcpAccess(request.params.ledgerId, 50) };
  });

  // -------------------------------------------------------------------------
  // The waitlist (public)
  // -------------------------------------------------------------------------

  /**
   * Join the waitlist.
   *
   * Idempotent: a second submission of the same address returns the same
   * code. That is friendlier than an error, and an error would also answer
   * the question "is this address on the list?" for anyone who asked.
   *
   * The response carries a position and a referral count and never an email,
   * so the code in somebody's share link reveals nothing about anyone else.
   */
  app.post<{ Body: { email?: string; referredBy?: string; source?: string } }>(
    '/api/waitlist',
    async (request, reply) => {
      const email = (request.body?.email ?? '').trim();
      if (!EMAIL.test(email) || email.length > 320) {
        return reply.status(400).send({
          error: 'invalid_email',
          message: 'That does not look like an email address.',
        });
      }

      const referredBy = (request.body?.referredBy ?? '').trim().toUpperCase();

      // `source` is whatever the page says it is, on a route anybody on the
      // internet can post to. It is only ever read back as a label in a count,
      // so it is either a page slug or nothing at all. Note what this does not
      // do: it does not truncate. Trimming an over-long value to 64 characters
      // would leave something that passes the pattern and means nothing, which
      // is a row of noise rather than a row that was refused.
      const offered = request.body?.source;
      const source =
        typeof offered === 'string' &&
        offered.length <= 64 &&
        /^[a-z0-9][a-z0-9/-]*$/.test(offered.trim())
          ? offered.trim()
          : null;

      const entry = store.joinWaitlist({
        email,
        referredByCode: referredBy === '' ? null : referredBy,
        source,
      });

      void telemetry.capture('waitlist_joined', {
        referred: referredBy !== '',
        position: store.waitlistPosition(entry.id),
      });

      // Idempotent per person via the key on the message, so a second
      // submission of the same address does not send a second copy. See
      // `sendMail` for why this is not awaited.
      sendMail(
        waitlistConfirmation({ siteUrl }, {
          to: entry.email,
          referralCode: entry.referralCode,
        }),
        'waitlist-confirmation',
      );

      return reply.status(201).send({
        code: entry.referralCode,
        position: store.waitlistPosition(entry.id),
        referrals: store.countReferrals(entry.referralCode),
        total: store.waitlistSize(),
      });
    },
  );

  /** How a share link checks in. Same shape, no email, no list. */
  app.get<{ Params: { code: string } }>('/api/waitlist/:code', async (request, reply) => {
    const entry = store.getWaitlistByCode(request.params.code.toUpperCase());
    if (entry === null) return reply.status(404).send({ error: 'unknown_code' });

    return {
      code: entry.referralCode,
      position: store.waitlistPosition(entry.id),
      referrals: store.countReferrals(entry.referralCode),
      total: store.waitlistSize(),
    };
  });

  /**
   * Leave the list, from the link at the foot of every message.
   *
   * POST rather than GET, because a mail client that prefetches links would
   * otherwise unsubscribe people who never clicked. The page behind the link
   * is what posts here.
   *
   * It answers 200 for a code it has never seen. A 404 would turn this into
   * an oracle: anyone holding a list of codes could learn which are real, and
   * a code is in the clear in an inbox. The person's experience is identical
   * either way — they are not on the list when they are done.
   */
  app.post<{ Params: { code: string } }>('/api/waitlist/:code/unsubscribe', async (request) => {
    const removed = store.leaveWaitlist(request.params.code.toUpperCase());

    // No code and no address in the event: that this happened is the product
    // fact worth having, and who it happened to is not.
    void telemetry.capture('waitlist_left', { known: removed });

    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // Capture
  // -------------------------------------------------------------------------

  /**
   * The extractor for this ledger.
   *
   * Built per request because it needs the ledger's base currency and today's
   * date, both of which decide how an amount with no currency is read. The
   * router itself is cheap; the model behind it is the expensive part and is
   * only reached when there is a key.
   */
  function extractorFor(baseCurrency: string, userId: string): ExtractionSetup {
    return createExtractionRouter({
      baseCurrency,
      today: options.today(),
      apiKey: options.geminiApiKey ?? process.env['GEMINI_API_KEY'],
      budget,
      userId,
      ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    });
  }

  /**
   * The plan's own limit on model-read captures.
   *
   * Only captures a *model* was paid for count. A capture the deterministic
   * parser served is free to run and is not what the plan sells, so charging
   * it against the allowance would be billing someone for our own cost
   * control — the router falls back to the parser when the spend ceiling
   * says no, and that is the operator's decision, not theirs.
   */
  function requireCaptureAllowance(userId: string, setup: ExtractionSetup): void {
    if (setup.provider === 'stub') return;
    const entitlement = entitlementFor(userId);
    const allowance = withinLimit({
      limit: entitlement.limits.aiCapturesPerMonth,
      used: options.store.modelCapturesThisMonth(userId, monthKey(options.today())),
      what: 'AI captures',
      upgradeTo: 'Plus removes the limit; manual entry is unlimited on every plan.',
    });
    if (!allowance.allowed) throw paymentRequired(allowance);
  }

  /**
   * Records what a call cost, so the next one is measured against it.
   *
   * Only paid calls: the parser is free, and counting it would make the
   * per-user limit protect nothing.
   */
  function chargeFor(
    userId: string,
    result: { provider: string; model: string; costUsd: number },
  ): void {
    budget.record({ userId, task: 'extract', ...result });
  }

  /**
   * Extraction. Returns drafts for review; nothing is written here.
   * Low confidence is not an error — it is what the confirmation queue is for.
   */
  app.post<{ Params: LedgerParams; Body: { text?: string } }>(
    '/api/ledgers/:ledgerId/capture/extract',
    async (request) => {
      const ledger = requireLedger(request.params.ledgerId, request);
      const setup = extractorFor(ledger.baseCurrency, userOf(request).id);
      requireCaptureAllowance(userOf(request).id, setup);

      const result = await setup.router.run<{ drafts: unknown[] }>({
        task: 'extract',
        region: options.region ?? 'global',
        input: { text: request.body.text ?? '' },
      });

      chargeFor(userOf(request).id, result);

      return {
        drafts: result.output.drafts,
        extractedBy: `${result.provider}/${result.model}`,
        costUsd: result.costUsd,
        // Set when a model was configured but the spend ceiling said no, so
        // the client can say "read by the parser" rather than imply a model.
        ...(setup.withheld === undefined ? {} : { withheld: setup.withheld }),
      };
    },
  );

  /**
   * Extraction from an image (FR-CAP-01/05).
   *
   * This is where the share sheet's outbox lands: a screenshot or a photo of
   * a receipt, base64, read by a multimodal model. Without a key there is
   * nothing that can read an image, and the route says so plainly rather than
   * returning an empty list that reads like "no amounts found".
   *
   * The image is never stored by this route. It travels to the model and
   * back; what persists is the draft the user confirms, with its provenance.
   */
  app.post<{
    Params: LedgerParams;
    Body: { imageBase64?: string; mimeType?: string; note?: string };
  }>('/api/ledgers/:ledgerId/capture/extract-image', async (request, reply) => {
    const ledger = requireLedger(request.params.ledgerId, request);
    const setup = extractorFor(ledger.baseCurrency, userOf(request).id);

    if (!setup.readsImages) {
      return reply.status(503).send({
        error: 'no_image_extractor',
        message:
          'Reading an image needs a model, and no GEMINI_API_KEY is configured. ' +
          'The capture is kept; it can be read once a key is set.',
      });
    }

    requireCaptureAllowance(userOf(request).id, setup);

    const image = request.body.imageBase64 ?? '';
    if (image === '') {
      return reply.status(400).send({ error: 'no_image', message: 'Send imageBase64.' });
    }

    const mimeType = request.body.mimeType ?? 'image/jpeg';

    /**
     * The original, when there is somewhere to keep it (FR-CAP-09).
     *
     * Stored before the model is called, so a row that reaches the ledger
     * always has its original behind it — the other order loses the image
     * whenever extraction fails, which is exactly when somebody wants to look
     * at it.
     */
    let provenanceId: string | null = null;
    if (storage.enabled) {
      const provenance = store.createProvenance({
        ledgerId: ledger.id,
        kind: 'screenshot',
        ref: 'pending',
        extractedBy: setup.describe,
      });
      const key = receiptKey({
        ledgerId: ledger.id,
        provenanceId: provenance.id,
        contentType: mimeType,
        today: options.today(),
      });
      await storage.put({
        key,
        body: Buffer.from(image.replace(/^data:[^;]+;base64,/, ''), 'base64'),
        contentType: mimeType,
      });
      store.updateProvenanceRef(provenance.id, key);
      provenanceId = provenance.id;
    }

    const result = await setup.router.run<{ drafts: unknown[] }>({
      task: 'extract',
      region: options.region ?? 'global',
      input: {
        text: request.body.note ?? '',
        baseCurrency: ledger.baseCurrency,
        today: options.today(),
      },
      images: [image.startsWith('data:') ? image : `data:${mimeType};base64,${image}`],
    });

    chargeFor(userOf(request).id, result);

    return {
      drafts: result.output.drafts,
      extractedBy: `${result.provider}/${result.model}`,
      costUsd: result.costUsd,
      // Passed back to the commit, so the row keeps the original it came from.
      provenanceId,
      originalKept: storage.enabled,
    };
  });

  /**
   * The original behind a figure (FR-CAP-09).
   *
   * A short-lived signed link rather than the bytes: the API never becomes a
   * proxy for image traffic, and the link is issued only after the row has
   * been shown to belong to the caller.
   */
  app.get<{ Params: { id: string } }>('/api/transactions/:id/receipt', async (request, reply) => {
    const transaction = requireOwnTransaction(request.params.id, request);
    const provenance =
      transaction.provenanceId === null ? null : store.getProvenance(transaction.provenanceId);

    if (provenance === null || !provenance.ref.startsWith('receipts/')) {
      return reply.status(404).send({
        error: 'no_original',
        message: 'There is no stored image behind this row.',
      });
    }

    const url = await storage.linkTo(provenance.ref);
    if (url === null) {
      return reply.status(410).send({
        error: 'original_gone',
        message: 'Receipts are deleted after their retention period, and this one is past it.',
      });
    }

    return { url, expiresInSeconds: 300, capturedAt: provenance.capturedAt };
  });

  /** Commit reviewed drafts. Each becomes a row with its provenance attached. */
  app.post<{
    Params: LedgerParams;
    Body: {
      accountId: string;
      source?: NewTransaction['source'];
      /** From extract-image: the row keeps the original it was read from. */
      provenanceId?: string;
      provenanceRef?: string;
      extractedBy?: string;
      drafts: {
        amountMinor: number;
        currency: string;
        date: string;
        merchantName?: string | null;
        categorySlug?: string | null;
        note?: string | null;
        confidence?: number;
        fxRate?: number;
      }[];
    };
  }>('/api/ledgers/:ledgerId/capture/commit', async (request, reply) => {
    const ledger = requireLedger(request.params.ledgerId, request);
    const body = request.body;
    const source = body.source ?? 'voice';

    const provenanceId =
      body.provenanceId !== undefined && store.getProvenance(body.provenanceId) !== null
        ? body.provenanceId
        : source === 'manual'
          ? null
          : store.createProvenance({
            ledgerId: ledger.id,
            kind: source === 'voice' ? 'voice' : source === 'photo' ? 'photo' : 'screenshot',
            ref: body.provenanceRef ?? 'in-app capture',
            extractedBy: body.extractedBy ?? null,
          }).id;

    const created = body.drafts.map((draft) => {
      const categoryId =
        draft.categorySlug != null
          ? `${ledger.id}:${draft.categorySlug}`
          : store.applyRules(ledger.id, {
              merchantName: draft.merchantName ?? null,
              note: draft.note ?? null,
            });

      const confidence = draft.confidence ?? null;
      return store.createTransaction({
        ledgerId: ledger.id,
        accountId: body.accountId,
        kind: draft.amountMinor > 0 ? 'income' : 'expense',
        date: draft.date,
        amountMinor: draft.amountMinor,
        currency: draft.currency,
        ...(draft.fxRate !== undefined ? { fxRate: draft.fxRate } : {}),
        categoryId,
        merchantName: draft.merchantName ?? null,
        note: draft.note ?? null,
        source,
        aiConfidence: confidence,
        provenanceId,
        // Anything the extractor was not sure about waits for a human.
        status: confidence !== null && confidence < 0.8 ? 'pending_review' : 'confirmed',
      });
    });

    reach(userOf(request).id, 'first_capture');

    // Counts and a source, never a figure: how often capture is used is a
    // product question, what was bought is not telemetry's business.
    void telemetry.capture(
      'capture_committed',
      { drafts: created.length, source, pendingReview: created.filter((row) => row.status === 'pending_review').length },
      userOf(request).id,
    );

    return reply.status(201).send({ transactions: created });
  });

  // -------------------------------------------------------------------------
  // Export — no paywall, ever (FR-OPN-01, P-3)
  // -------------------------------------------------------------------------

  app.get<{ Params: LedgerParams }>('/api/ledgers/:ledgerId/export.csv', async (request, reply) => {
    requireLedger(request.params.ledgerId, request);
    const rows = store.listTransactions(request.params.ledgerId, { limit: 100_000 });
    const header = [
      'id', 'date', 'kind', 'amount', 'currency', 'fx_rate', 'fx_rate_source', 'fx_as_of',
      'base_amount', 'base_currency', 'category_id', 'merchant', 'note', 'tags', 'source', 'status',
    ];
    const body = rows.map((txn) =>
      [
        txn.id,
        txn.date,
        txn.kind,
        // Major units, so the file opens correctly in a spreadsheet.
        (txn.amountMinor / minorUnitsPerMajor(txn.currency)).toFixed(
          String(minorUnitsPerMajor(txn.currency)).length - 1,
        ),
        txn.currency,
        txn.fxRate,
        txn.fxRateSource,
        txn.fxAsOf,
        (txn.baseAmountMinor / minorUnitsPerMajor(txn.baseCurrency)).toFixed(2),
        txn.baseCurrency,
        txn.categoryId,
        txn.merchantName,
        txn.note,
        txn.tags.join('|'),
        txn.source,
        txn.status,
      ]
        .map(csvCell)
        .join(','),
    );

    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="kiwi-export.csv"')
      .send([header.join(','), ...body].join('\n'));
  });

  return app;
}
