# syntax=docker/dockerfile:1.7
# Two images from one file:
#   docker build --target api -t payvoy-api .
#   docker build --target web -t payvoy-web .

ARG NODE_VERSION=22

# ------------------------------------------------------------------ dependencies, exactly as in the lockfile
FROM node:${NODE_VERSION}-alpine AS manifests
ENV CI=true PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN npm install --global pnpm@10.34.9
WORKDIR /repo
# Manifests first, so source changes reuse the cached install layers.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

# ------------------------------------------------------------------ build
FROM manifests AS build
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm install --frozen-lockfile
COPY tsconfig.base.json ./
COPY packages/core packages/core
RUN pnpm --filter @payvoy/core build

# Each image builds only its own part, side by side.
FROM build AS build-api
COPY apps/api apps/api
RUN pnpm --filter @payvoy/api build

FROM build AS build-web
COPY apps/web apps/web
RUN pnpm --filter @payvoy/web build

# What the API needs at run time, without the build tools. Starts from `build`, so the downloads are cached.
FROM build AS runtime
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
  rm -rf node_modules packages/*/node_modules apps/*/node_modules \
  && pnpm install --prod --frozen-lockfile --prefer-offline --filter '@payvoy/api...'

# ------------------------------------------------------------------ api
FROM node:${NODE_VERSION}-alpine AS api
ENV NODE_ENV=production PORT=4800
WORKDIR /app
COPY --from=runtime /repo/node_modules ./node_modules
COPY --from=runtime /repo/packages/core/node_modules ./packages/core/node_modules
COPY --from=runtime /repo/packages/core/package.json ./packages/core/
COPY --from=runtime /repo/packages/core/dist ./packages/core/dist
COPY --from=runtime /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=build-api /repo/apps/api/package.json ./apps/api/
COPY --from=build-api /repo/apps/api/dist ./apps/api/dist
WORKDIR /app/apps/api
USER node
EXPOSE 4800
# The first start deploys the contracts and loads the demo network, which takes a minute or two.
HEALTHCHECK --interval=10s --timeout=3s --start-period=240s --retries=10 \
  CMD wget -qO- http://127.0.0.1:4800/health || exit 1
CMD ["node", "dist/index.js"]

# ------------------------------------------------------------------ web
FROM nginxinc/nginx-unprivileged:stable-alpine AS web
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY docker/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY docker/api-proxy.conf /etc/nginx/snippets/api-proxy.conf
COPY --from=build-web /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
