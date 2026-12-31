# Prisms API image (Hono + Better Auth + pg-boss jobs). Built from the repo
# root context so the pnpm workspace (core, db, server) resolves.
#
# Layering (audit S10-F6): the dependency layer is keyed on the lockfile alone
# (`pnpm fetch` into the store), so source-only changes rebuild in seconds
# without re-downloading packages; the runtime stage ships only the server's
# workspace subtree (core + db + server) and its node_modules — no pnpm store,
# no unrelated workspace packages.
# syntax=docker/dockerfile:1

# NOTE on the Node major: 26 was "Current" when this was first pinned and has been an
# LTS line, with security backports, since 2026-10. The digest fixes the exact image;
# .github/dependabot.yml proposes the next one.

# --- deps: lockfile-first package fetch (cache-friendly) ---------------------
FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS deps
WORKDIR /app
RUN npm install -g pnpm@11.5.3
# (the lockfile names its patches, and pnpm wants them there even for a package it leaves out)
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches patches
RUN pnpm fetch

# --- build: manifests + sources, offline filtered install --------------------
FROM deps AS build
COPY package.json ./
# Every workspace manifest must be present for --frozen-lockfile to validate
# (the lockfile spans all of them; deploy-config.test.ts checks the list); only the server subtree gets sources.
COPY packages/ui/package.json packages/ui/
COPY apps/web/package.json apps/web/
COPY apps/mobile/package.json apps/mobile/
COPY apps/desktop/package.json apps/desktop/
COPY apps/waitlist/package.json apps/waitlist/
COPY packages/core packages/core
COPY packages/db packages/db
COPY apps/server apps/server
# --prod: what the server runs on (tsx is one of those), not what it is built and tested with.
# `pnpm fetch` unpacked every package of the workspace here, the phone's build tools too: they go first.
RUN rm -rf node_modules && pnpm install --prod --frozen-lockfile --offline --filter "@prisms/server..."
# Better Auth names drizzle-kit as an optional peer, so it comes along, with two old esbuilds of its
# own. It generates migrations on a developer's machine and is never run here (tsx has its own esbuild).
RUN cd node_modules/.pnpm && rm -rf drizzle-kit@* @esbuild-kit+* esbuild@0.18.* @esbuild+*@0.18.* esbuild@0.25.* @esbuild+*@0.25.*

# --- runtime: the server subtree only (no pnpm store, no fetch cache) --------
FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS runtime
WORKDIR /app
# Nothing is installed in here any more, so nothing that installs is shipped.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-v*
COPY --from=build --chown=node:node /app /app

ENV NODE_ENV=production
ENV PORT=3001
EXPOSE 3001

# SEC-1/F14: drop root. The API needs no privileged port (3001) and writes
# nothing outside the container, so a container escape or an RCE in a dependency
# should not land as uid 0. `node` (uid 1000) ships with the base image; it owns
# /app (the files since they were copied).
RUN chown node:node /app
USER node

# Apply forward-only migrations, then serve the API + start pg-boss jobs. `exec` leaves
# one process, the server itself (the same command as its `start` script), so a stop
# reaches it and it finishes what it is doing instead of being killed.
CMD ["sh", "-c", "(cd packages/db && node --import tsx src/cli/db-migrate.ts) && cd apps/server && exec node --import tsx src/main.ts"]
