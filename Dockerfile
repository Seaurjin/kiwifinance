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
# corepack reads `packageManager` in package.json, so the image installs with
# the same pnpm that wrote pnpm-lock.yaml. Without that pin it fetches whatever
# pnpm is newest the day the image is built — a major version can ignore
# settings the lockfile depends on, which is a deploy that breaks with no
# commit behind it.
RUN corepack enable

WORKDIR /app

# ---------------------------------------------------------------------------
# Dependencies
#
# A pnpm workspace install needs every workspace package.json at its own path,
# so this stage copies the source tree before installing — which means a code
# change does invalidate the install layer. Copying only the manifests would fix
# that, but it needs BuildKit's `COPY --parents` and the dockerfile:1.7-labs
# syntax directive, and a builder that rejects the directive is a failed deploy.
# Not worth it while builds are rare; revisit if build minutes start to cost.
# ---------------------------------------------------------------------------

FROM base AS deps

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/ packages/
COPY apps/ apps/

# Only the two server apps and what they depend on. The workspace also holds
# the Expo app, and installing React Native into a server image costs 300MB
# and a build minute for a toolchain that never runs here: 462MB -> 161MB.
RUN pnpm install --frozen-lockfile --prod=false \
      --filter "@kiwi/api..." --filter "@kiwi/mcp..."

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

# Runs as root, which is the base image's default and which Railway needs:
# Railway mounts volumes owned by root, and its own docs say an image with a
# non-root UID "will have permissions issues when performing operations
# within an attached volume". Their fix is a RAILWAY_RUN_UID=0 service
# variable, but .railway/railway.ts ignores RAILWAY_* on purpose (Railway
# sets those itself), so the image not dropping privileges is the simpler
# half of the same decision. The process writes one file, inside the volume.

# Railway sets PORT; the fallback is for running the image by hand.
EXPOSE 8787
EXPOSE 8788

CMD ["sh", "-c", "exec node --experimental-transform-types --no-warnings \"apps/$SERVICE/src/main.ts\""]
