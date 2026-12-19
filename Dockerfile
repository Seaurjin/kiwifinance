# One image, two entry points.
#
# The API and the MCP server share every package they import, so building them
# twice would mean two installs, two copies of the workspace and two chances
# for the two to drift apart. `SERVICE` picks which one runs.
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

# Which service this container is. Overridden per Fly app; see fly.*.toml.
ENV SERVICE=api
ENV PORT=8787

# The commit, so an error in Sentry can be read against a known tree.
ARG GIT_COMMIT=dev
ENV GIT_COMMIT=$GIT_COMMIT

# Not root: nothing here needs to write outside the ledger's own file.
USER node

EXPOSE 8787
EXPOSE 8788

CMD ["sh", "-c", "node --experimental-transform-types --no-warnings apps/${SERVICE}/src/main.ts"]
