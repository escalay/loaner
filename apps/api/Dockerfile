# The Loaner in one image, with its own Docker engine for container machines, built from the repository root
# (it uses the workspace's packages/machine):
#   docker build -f apps/api/Dockerfile -t loaner .
#   docker run -d --privileged -p 4400:80 -v loaner:/state -e ADMIN_KEY=… loaner
# Without --privileged it serves wasm machines only. With DOCKER_ENGINES set it uses those engines instead of its own
# (deploy/engines/compose.yaml does). `docker run --rm loaner keys` prints new keys as .env lines.
FROM node:26-alpine AS deps
WORKDIR /repo
# Node 25+ no longer ships corepack: it comes from npm, then installs the pnpm package.json names
RUN npm install -g corepack@0.36.0 && corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/machine/package.json packages/machine/
COPY apps/api/package.json apps/api/
COPY patches patches/
# Only the packages this image holds: vendor/ is the desktop's, not the API's
RUN sed -i '/^  - vendor\//d' pnpm-workspace.yaml \
  && pnpm install --prod --ignore-scripts --filter @loaner/api...

FROM node:26-alpine
# gVisor, pinned: a release of google/gvisor (its tags are release-<date>.<n>), checked against its own checksum
ARG GVISOR_RELEASE=20261123.2
# Its own engine (dockerd, containerd, runc), tini to reap and pass signals, and gVisor's runsc for DOCKER_RUNTIME=runsc
# (allowed to open host sockets, a machine's way out; to run setuid programs, sudo; and writing to disk, not memory)
RUN apk add --no-cache docker-engine docker-cli iptables ip6tables tini \
  && apk add --no-cache --virtual .gvisor zstd \
  && arch="$(uname -m)" && base="https://storage.googleapis.com/gvisor/releases/release/${GVISOR_RELEASE}/$arch" \
  && mkdir -p /opt/gvisor && cd /opt/gvisor \
  && wget -q "$base/gvisor.tar.zstd" "$base/gvisor.tar.zstd.sha512" \
  && [ "$(cut -d' ' -f1 gvisor.tar.zstd.sha512)" = "$(sha512sum gvisor.tar.zstd | cut -d' ' -f1)" ] \
  && zstd -dc gvisor.tar.zstd | tar -x && rm gvisor.tar.zstd gvisor.tar.zstd.sha512 \
  && ln -s /opt/gvisor/containerd-shim-runsc-v1 /usr/local/bin/containerd-shim-runsc-v1 \
  && apk del .gvisor \
  && mkdir -p /etc/docker \
  && printf '{"runtimes": {"runsc": {"path": "/opt/gvisor/runsc", "runtimeArgs": ["--host-uds=open", "--allow-suid", "--overlay2=root:self"]}}}\n' \
     > /etc/docker/daemon.json
WORKDIR /repo
COPY --from=deps /repo /repo
COPY packages/machine packages/machine
COPY apps/api/src apps/api/src
COPY apps/api/brand apps/api/brand
COPY apps/api/guide apps/api/guide
COPY apps/api/container apps/api/container
COPY apps/api/tsconfig.json apps/api/
WORKDIR /repo/apps/api
# Keys asked for unless AUTH=open: a deployed box is reachable by others
ENV PORT=80 STATE_DIR=/state NODE_ENV=production AUTH=keys LOANER_INSTALL=docker
EXPOSE 80
VOLUME /state
HEALTHCHECK --interval=10s --start-period=30s CMD wget -qO- http://127.0.0.1/api/health || exit 1
ENTRYPOINT ["/sbin/tini", "--", "/bin/sh", "/repo/apps/api/container/start.sh"]
