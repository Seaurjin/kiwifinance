# One image, one process — for now.
#
# Before there are paying users the API and the MCP server run together:
# two Railway services cost twice as much as one and serve the same nobody.
# `SERVICE` still picks which entry point runs, so splitting them apart again
# is a variable change rather than a rewrite.
#
# The two static sites are not here at all. They are built by Cloudflare
# Pages, which is free and which Cloudflare is already doing for this account.
#
# There is no build step: the apps run TypeScript directly on Node 22's own
# type stripping, which is also how they run in development. One fewer
# artefact between the source and the thing that is serving.

FROM node:22-slim AS base

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable

WORKDIR /app

# ---------------------------------------------------------------------------
# Dependencies, cached on the lockfile alone so a code change does not reinstall
# ---------------------------------------------------------------------------

FROM base AS deps

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/ packages/
COPY apps/ apps/

RUN pnpm install --frozen-lockfile --prod=false

# ---------------------------------------------------------------------------
# What actually runs
# ---------------------------------------------------------------------------

FROM base AS runtime

ENV NODE_ENV=production

COPY --from=deps /app /app

# Which entry point runs: `api` (which also serves /mcp while KIWI_WITH_MCP is
# set) or `mcp` on its own. Set in .railway/railway.ts.
ENV SERVICE=api
ENV KIWI_WITH_MCP=1

# The commit, so an error in Sentry can be read against a known tree.
ARG GIT_COMMIT=dev
ENV GIT_COMMIT=$GIT_COMMIT

# Not root: nothing here needs to write outside the ledger's own file.
USER node

# Railway sets PORT; the fallback is for running the image by hand.
EXPOSE 8787
EXPOSE 8788

CMD ["sh", "-c", "exec node --experimental-transform-types --no-warnings \"apps/$SERVICE/src/main.ts\""]
