/**
 * The Railway project, as code.
 *
 * `railway.json` and `railway.toml` are deprecated — new services cannot opt
 * into them at all, and existing files stop being read on 2027-01-01 — so
 * this is Infrastructure as Code: one file describing the whole environment,
 * applied with `railway config apply` after a plan you read first.
 *
 * Four services from one image. The API and the MCP server are separate so
 * that an AI hitting a rate limit on MCP cannot slow down the app its owner
 * is using; the two sites are separate so a landing-page deploy never touches
 * the app.
 *
 * What is deliberately *not* here: secrets. `preserve()` means the value
 * stays in Railway and is never written into this file or printed by a plan.
 */

import { defineRailway, github, preserve, project, service, volume } from 'railway/iac';

/** US West Metal. The first market is North America; see docs/06-roadmap.md. */
const REGION = 'us-west2';

const REPO = 'Seaurjin/kiwifinance';
const BRANCH = 'main';

/** Set on every service, so an error in Sentry can be read against a tree. */
const common = {
  NODE_ENV: 'production',
  GIT_COMMIT: '${{RAILWAY_GIT_COMMIT_SHA}}',
};

/** Secrets live in Railway. Declared here only so the file owns the key. */
const secrets = {
  SUPABASE_URL: preserve(),
  SUPABASE_JWT_SECRET: preserve(),
  SENTRY_DSN: preserve(),
  POSTHOG_KEY: preserve(),
};

export default defineRailway(() => {
  /**
   * The ledger's SQLite file. Local-first means the server keeps one too, and
   * without a volume a deploy would be a reset.
   */
  const data = volume('kiwi-data', { region: REGION, sizeMB: 2048 });

  const api = service('api', {
    source: github(REPO, { branch: BRANCH }),
    build: {
      builder: 'DOCKERFILE',
      dockerfilePath: 'Dockerfile',
      // The two sites do not rebuild the API, and vice versa.
      watchPatterns: ['apps/api/**', 'apps/mcp/**', 'packages/**', 'Dockerfile', 'pnpm-lock.yaml'],
    },
    healthcheck: '/health',
    healthcheckTimeout: 30,
    replicas: { [REGION]: 1 },
    volumeMounts: { '/data': data },
    env: {
      ...common,
      ...secrets,
      SERVICE: 'api',
      KIWI_DB: '/data/kiwi.db',
      GEMINI_API_KEY: preserve(),
      R2_ACCOUNT_ID: preserve(),
      R2_BUCKET: preserve(),
      R2_ACCESS_KEY_ID: preserve(),
      R2_SECRET_ACCESS_KEY: preserve(),
      R2_RETENTION_DAYS: '30',
    },
  });

  const mcp = service('mcp', {
    source: github(REPO, { branch: BRANCH }),
    build: {
      builder: 'DOCKERFILE',
      dockerfilePath: 'Dockerfile',
      watchPatterns: ['apps/mcp/**', 'packages/**', 'Dockerfile', 'pnpm-lock.yaml'],
    },
    replicas: { [REGION]: 1 },
    env: {
      ...common,
      ...secrets,
      SERVICE: 'mcp',
      // Read-only: an outside AI reaches the same ledger file through the
      // API's volume only once that is a shared database. Until then this
      // service seeds its own, which is why it is not the one users write to.
      KIWI_DB: '/tmp/kiwi.db',
    },
  });

  const web = service('web', {
    source: github(REPO, { branch: BRANCH }),
    build: {
      builder: 'DOCKERFILE',
      dockerfilePath: 'Dockerfile',
      watchPatterns: ['apps/web/**', 'packages/**', 'Dockerfile', 'pnpm-lock.yaml'],
    },
    replicas: { [REGION]: 1 },
    env: {
      ...common,
      SERVICE: 'web',
      // Build-time values: Vite inlines them, so a change needs a rebuild.
      VITE_API_URL: '${{api.RAILWAY_PUBLIC_DOMAIN}}',
      VITE_SUPABASE_URL: preserve(),
      VITE_SUPABASE_ANON_KEY: preserve(),
    },
  });

  const landing = service('landing', {
    source: github(REPO, { branch: BRANCH }),
    build: {
      builder: 'DOCKERFILE',
      dockerfilePath: 'Dockerfile',
      watchPatterns: ['apps/landing/**', 'packages/brand/**', 'Dockerfile', 'pnpm-lock.yaml'],
    },
    replicas: { [REGION]: 1 },
    env: {
      ...common,
      SERVICE: 'landing',
      VITE_API_URL: '${{api.RAILWAY_PUBLIC_DOMAIN}}',
    },
  });

  return project('kiwi-finance', {
    // Railway sets its own RAILWAY_* variables, and PORT on every service.
    variables: { ignore: ['RAILWAY_*', 'PORT'] },
    resources: [api, mcp, web, landing, data],
  });
});
