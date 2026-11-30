# The Machines API in one image, with its own Docker engine for container machines, built from the repository root
# (it uses the workspace's packages/machine):
#   docker build -f apps/machines-api/Dockerfile -t machines-api .
#   docker run -d --privileged -p 4400:80 -v machines:/state -e ADMIN_KEY=… machines-api
# Without --privileged it serves wasm machines only. With DOCKER_ENGINES set it uses those engines instead of its own
# (compose.yaml at the root does).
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
# Its own engine (dockerd, containerd, runc), tini to reap and pass signals, and gVisor's runsc for DOCKER_RUNTIME=runsc
# (allowed to open host sockets, a machine's way out; to run setuid programs, sudo; and writing to disk, not memory)
RUN apk add --no-cache docker-engine docker-cli iptables ip6tables tini \
  && apk add --no-cache --virtual .gvisor zstd \
  && arch="$(uname -m)" && base="https://storage.googleapis.com/gvisor/releases/release/latest/$arch" \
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
COPY apps/machines-api/src apps/machines-api/src
COPY apps/machines-api/brand apps/machines-api/brand
COPY apps/machines-api/guide apps/machines-api/guide
COPY apps/machines-api/container apps/machines-api/container
COPY apps/machines-api/tsconfig.json apps/machines-api/
WORKDIR /repo/apps/machines-api
# Keys asked for unless AUTH=open: a deployed box is reachable by others
ENV PORT=80 STATE_DIR=/state NODE_ENV=production AUTH=keys
EXPOSE 80
VOLUME /state
HEALTHCHECK --interval=10s --start-period=30s CMD wget -qO- http://127.0.0.1/api/health || exit 1
ENTRYPOINT ["/sbin/tini", "--", "/bin/sh", "/repo/apps/machines-api/container/start.sh"]
