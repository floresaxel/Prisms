# Prisms web image: build the Vite/PWA bundle, then serve it (and reverse-proxy
# /api, /sync → api and /powersync → powersync) with nginx. Built from the repo
# root context so the pnpm workspace resolves.
# syntax=docker/dockerfile:1
FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS build
WORKDIR /app
RUN npm install -g pnpm@11.5.3
COPY . .
RUN pnpm install --frozen-lockfile --filter "@prisms/web..."
# PowerSync's public URL is baked into the bundle at build time (the browser
# connects to it directly for the sync stream).
ARG VITE_POWERSYNC_URL=/powersync
ENV VITE_POWERSYNC_URL=${VITE_POWERSYNC_URL}
RUN pnpm --filter @prisms/web build

# SEC-1/F14 note: this stage keeps the stock nginx image, whose master process
# runs as root and drops workers to the unprivileged `nginx` user — the upstream
# default. Going fully rootless means the `nginxinc/nginx-unprivileged` image, a
# listen-port move off :80 and a matching docker-compose port remap; that is a
# deployment-topology change, deliberately NOT bundled into a security pass that
# cannot be end-to-end tested here. Tracked in the playbook. docker-compose.prod.yml
# leaves that master the four capabilities it uses, of the usual fourteen (V-22).
FROM nginx:1.30-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce
# Alpine's own fixes reach its packages before they reach a new nginx image.
RUN apk upgrade --no-cache
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
COPY infra/nginx/headers.conf /etc/nginx/prisms/headers.conf
COPY infra/nginx/web.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
