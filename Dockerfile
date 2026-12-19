# One image, four entry points.
#
# The API, the MCP server, the web app and the landing page share every
# package they import, so building them separately would mean four installs,
# four copies of the workspace and four chances to drift apart. `SERVICE`
# picks which one runs, and Railway sets it per service.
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

# The two static sites are built here; the servers need no build step at all.
RUN pnpm build:web && pnpm build:landing

# ---------------------------------------------------------------------------
# What actually runs
# ---------------------------------------------------------------------------

FROM base AS runtime

ENV NODE_ENV=production

COPY --from=deps /app /app

# Which service this container is: api, mcp, web or landing.
# Set per service in .railway/railway.ts.
ENV SERVICE=api

# The commit, so an error in Sentry can be read against a known tree.
ARG GIT_COMMIT=dev
ENV GIT_COMMIT=$GIT_COMMIT

# Not root: nothing here needs to write outside the ledger's own file.
USER node

# Railway sets PORT; the fallbacks are for running the image by hand.
EXPOSE 8787
EXPOSE 8788
EXPOSE 8080

# The two servers run TypeScript directly; the two sites are already built.
CMD ["sh", "-c", "case \"$SERVICE\" in \\
  web|landing) exec node --experimental-transform-types --no-warnings scripts/serve-static.ts \"apps/$SERVICE/dist\" ;; \\
  *) exec node --experimental-transform-types --no-warnings \"apps/$SERVICE/src/main.ts\" ;; \\
esac"]
