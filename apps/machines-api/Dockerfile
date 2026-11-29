# The Machines API, built from the repository root (it uses the workspace's packages/machine):
#   docker build -f apps/machines-api/Dockerfile .      or      docker compose up (compose.yaml at the root)
FROM node:24-alpine AS deps
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/machine/package.json packages/machine/
COPY apps/machines-api/package.json apps/machines-api/
# Only the packages this image holds: vendor/ is the desktop's, not the API's
RUN sed -i '/^  - vendor\//d' pnpm-workspace.yaml \
  && pnpm install --prod --ignore-scripts --filter machines-api...

FROM node:24-alpine
WORKDIR /repo
COPY --from=deps /repo /repo
COPY packages/machine packages/machine
COPY apps/machines-api/src apps/machines-api/src
COPY apps/machines-api/brand apps/machines-api/brand
COPY apps/machines-api/guide apps/machines-api/guide
COPY apps/machines-api/container apps/machines-api/container
COPY apps/machines-api/tsconfig.json apps/machines-api/
WORKDIR /repo/apps/machines-api
ENV PORT=80 STATE_DIR=/state NODE_ENV=production
EXPOSE 80
VOLUME /state
HEALTHCHECK --interval=10s --start-period=30s CMD wget -qO- http://127.0.0.1/api/health || exit 1
ENTRYPOINT ["/bin/sh", "/repo/apps/machines-api/container/entrypoint.sh"]
