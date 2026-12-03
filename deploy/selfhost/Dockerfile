# syntax=docker/dockerfile:1.7
# The LSR site as one container, for self-hosting (docs/self-hosting.md). Build from the repo root:
#
#   docker build -f deploy/selfhost/Dockerfile -t lsr-platform \
#     --build-arg NEXT_PUBLIC_SUPABASE_URL=... --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY=... .
#
# NEXT_PUBLIC_* values are compiled into the browser code, so they're build arguments; they're all
# public. Everything secret comes from app.env on the host when the container starts, never from here.

ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
# Prisma reads OpenSSL's version to pick its query engine
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/* && corepack enable

FROM base AS build
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/platform/package.json apps/platform/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY apps/platform apps/platform

ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_SITE_URL=https://www.longhornsimracing.org
ARG NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME
ARG NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET
ARG NEXT_PUBLIC_SHOP_ENABLED
# Standalone output, and slides rendered with the system Chromium (next.config.ts)
ENV LSR_STANDALONE=1
RUN pnpm --filter @lsr/platform build

FROM base AS runtime
# Chromium renders Jack's slides (src/server/jack/decks/renderer.ts finds /usr/bin/chromium); the
# fonts cover text a slide doesn't load from Google Fonts
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium fonts-liberation fonts-noto-core fonts-noto-color-emoji \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# JACK_CHROME_NO_SANDBOX: see launchBrowser in renderer.ts (the container is the sandbox)
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 JACK_CHROME_PATH=/usr/bin/chromium JACK_CHROME_NO_SANDBOX=1
COPY --from=build --chown=node:node /repo/apps/platform/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/platform/.next/static ./apps/platform/.next/static
COPY --from=build --chown=node:node /repo/apps/platform/public ./apps/platform/public
# The image optimizer caches here; compose mounts a volume over it so the cache survives deploys
RUN mkdir -p apps/platform/.next/cache && chown node:node apps/platform/.next/cache
USER node
EXPOSE 3000
CMD ["node", "apps/platform/server.js"]
