/**
 * The Railway project, as code.
 *
 * `railway.json` and `railway.toml` are deprecated — new services cannot opt
 * into them at all, and existing files stop being read on 2027-01-01 — so
 * this is Infrastructure as Code: one file describing the whole environment,
 * applied with `railway config apply` after a plan you read first.
 *
 * **One service, on purpose.** The API and the MCP server run in the same
 * process until there are paying users: two services cost twice as much and
 * serve the same nobody, and the Hobby plan's included usage is the budget
 * this has to fit inside. The two static sites are not here either — they are
 * on Cloudflare Pages, which is free.
 *
 * Splitting them apart is the upgrade path, and it is a change to this file
 * rather than to any code: a second `service(...)` with SERVICE: 'mcp' and
 * KIWI_WITH_MCP unset. See docs/08-deploy.md for when that becomes worth it.
 *
 * What is deliberately *not* here: secrets. `preserve()` means the value
 * stays in Railway and is never written into this file or printed by a plan.
 */

import { defineRailway, github, preserve, project, service, volume } from 'railway/iac';

/** US West Metal. The first market is North America; see docs/06-roadmap.md. */
const REGION = 'us-west2';

const REPO = 'Seaurjin/kiwifinance';
const BRANCH = 'main';

export default defineRailway(() => {
  /**
   * The ledger's SQLite file. Local-first means the server keeps one too, and
   * without a volume a deploy would be a reset.
   *
   * A volume keeps costing while the service sleeps — it is the one charge
   * Serverless does not remove — so it is deliberately small.
   */
  const data = volume('kiwi-data', { region: REGION, sizeMB: 1024 });

  const app = service('app', {
    source: github(REPO, { branch: BRANCH }),
    build: {
      builder: 'DOCKERFILE',
      dockerfilePath: 'Dockerfile',
      // The static sites build on Cloudflare Pages, so a change to either of
      // them must not rebuild this.
      watchPatterns: [
        'apps/api/**',
        'apps/mcp/**',
        'packages/**',
        'Dockerfile',
        'pnpm-lock.yaml',
      ],
    },
    healthcheck: '/health',
    healthcheckTimeout: 30,
    replicas: { [REGION]: 1 },
    volumeMounts: { '/data': data },
    env: {
      NODE_ENV: 'production',
      GIT_COMMIT: '${{RAILWAY_GIT_COMMIT_SHA}}',

      SERVICE: 'api',
      // Serves /mcp from this same process. Unset it the day MCP gets its own
      // service, and nothing else changes.
      KIWI_WITH_MCP: '1',
      KIWI_DB: '/data/kiwi.db',

      // The base currency a new account's first ledger gets. `preserve()` rather
      // than a literal on purpose: it is already set in Railway, and an apply
      // that silently changed someone's existing ledgers' currency would be
      // worse than one that leaves it alone. Unset on a fresh project, the API
      // falls back to USD, which is the first market anyway.
      KIWI_DEFAULT_CURRENCY: preserve(),

      // Secrets live in Railway. Declared only so this file owns the key.
      SUPABASE_URL: preserve(),
      SUPABASE_JWT_SECRET: preserve(),
      GEMINI_API_KEY: preserve(),
      SENTRY_DSN: preserve(),
      POSTHOG_KEY: preserve(),

      R2_ACCOUNT_ID: preserve(),
      R2_BUCKET: preserve(),
      R2_ACCESS_KEY_ID: preserve(),
      R2_SECRET_ACCESS_KEY: preserve(),
      R2_RETENTION_DAYS: '30',
      R2_BACKUP_DAYS: '30',

      // The secret POST /api/admin/backup requires; the nightly GitHub Actions
      // job carries the same value. Unset, that route is shut rather than open.
      KIWI_BACKUP_TOKEN: preserve(),

      // RevenueCat's webhook secret. Unset, that route refuses every caller
      // rather than defaulting to open.
      REVENUECAT_WEBHOOK_SECRET: preserve(),

      // Reads the funnel route. Its own secret rather than the backup token,
      // which reads every row in the database. Unset, that route is shut.
      KIWI_ADMIN_TOKEN: preserve(),

      // Which A/B experiments are running: 'trial_length', 'paywall', or
      // both, comma-separated. Unset puts every account on the control arm,
      // which is the product as it shipped.
      KIWI_EXPERIMENTS: preserve(),

      // Web checkout. The signing secret is the only credential: Payment
      // Links need no API key, so the worst a leak allows is a forged
      // entitlement, not a charge. Unset, the webhook refuses every caller.
      STRIPE_WEBHOOK_SECRET: preserve(),
      STRIPE_LINK_PLUS_MONTHLY: preserve(),
      STRIPE_LINK_PLUS_YEARLY: preserve(),
      STRIPE_LINK_PRO_MONTHLY: preserve(),
      STRIPE_LINK_PRO_YEARLY: preserve(),
      STRIPE_PRICE_PLUS_MONTHLY: preserve(),
      STRIPE_PRICE_PLUS_YEARLY: preserve(),
      STRIPE_PRICE_PRO_MONTHLY: preserve(),
      STRIPE_PRICE_PRO_YEARLY: preserve(),

      // Transactional mail. Both of these together turn sending on; either
      // alone is refused rather than guessed at, because the failure mode of
      // guessing is mail that is accepted and never arrives. Unset, the API
      // sends nothing and says so, which is the state the repository ships in.
      EMAIL_API_KEY: preserve(),
      EMAIL_FROM: preserve(),
      // Only for a provider that is not Resend; the default endpoint is theirs.
      EMAIL_ENDPOINT: preserve(),
      // Where links inside those messages point. A link in somebody's inbox
      // outlives the deploy that sent it, so this is configuration and not a
      // value read at the point of use.
      KIWI_SITE_URL: preserve(),

      // The ceiling that makes a runaway model bill impossible. See
      // @kiwi/model-router's budget guard: past it, extraction falls back to
      // the deterministic parser rather than spending more.
      AI_MONTHLY_BUDGET_USD: '10',
      AI_USER_DAILY_CALLS: '50',
    },
  });

  return project('kiwi-finance', {
    // Railway sets its own RAILWAY_* variables, and PORT on every service.
    variables: { ignore: ['RAILWAY_*', 'PORT'] },
    resources: [app, data],
  });
});
