#!/bin/sh
# The image's first process (under tini). With no DOCKER_ENGINES named, it starts the image's own Docker engine when
# it can (the container is privileged), its data in /state/docker, and runs container machines there; without
# privilege it serves wasm machines only, and says so. Then the API. On the way out: the API first, then the engine.
set -u
# `keys`: print a new ADMIN_KEY and OAUTH_SIGNING_KEY as .env lines, and start nothing
if [ "${1:-}" = keys ]; then exec node_modules/.bin/tsx src/keys.ts; fi
SOCKET=unix:///run/machines-docker.sock
engine=
if [ -z "${DOCKER_ENGINES:-}" ] && [ "${DRIVERS:-}" != unkernel ]; then
  mkdir -p /state/docker
  # A restarted container keeps /run: the last engine's pid file and state would stop this one from starting
  rm -rf /run/machines-docker /run/machines-docker.pid
  # cgroup v2: this container's own processes move into a child group and every controller is handed down, so the
  # engine can make a group per machine (what Docker's own dind image does)
  if [ -f /sys/fs/cgroup/cgroup.controllers ]; then
    mkdir -p /sys/fs/cgroup/init
    xargs -rn1 </sys/fs/cgroup/cgroup.procs >/sys/fs/cgroup/init/cgroup.procs 2>/dev/null || :
    sed -e 's/ / +/g' -e 's/^/+/' </sys/fs/cgroup/cgroup.controllers >/sys/fs/cgroup/cgroup.subtree_control 2>/dev/null || :
  fi
  dockerd --data-root /state/docker --host "$SOCKET" --exec-root /run/machines-docker --pidfile /run/machines-docker.pid \
    >/state/dockerd.log 2>&1 &
  engine=$!
  tries=0
  until docker -H "$SOCKET" info >/dev/null 2>&1; do
    tries=$((tries + 1))
    if [ "$tries" -gt 120 ] || ! kill -0 "$engine" 2>/dev/null; then break; fi
    sleep 0.5
  done
  if docker -H "$SOCKET" info >/dev/null 2>&1; then
    export DOCKER_ENGINES="$SOCKET" DRIVERS="${DRIVERS:-docker,unkernel}"
    echo "loaner: its own Docker engine is up (data in /state/docker)"
  else
    echo "loaner: no Docker engine could start in this container (run it with --privileged for container machines): serving wasm machines only. The engine's log is /state/dockerd.log" >&2
    kill "$engine" 2>/dev/null
    engine=
    export DRIVERS=unkernel
  fi
fi

/bin/sh /repo/apps/api/container/entrypoint.sh &
api=$!
stop() {
  echo "loaner: stopping (the API, then the engine and its machines)"
  kill -TERM "$api" 2>/dev/null
  wait "$api"
  if [ -n "$engine" ]; then kill -TERM "$engine" 2>/dev/null; wait "$engine"; fi
  exit 0
}
trap stop TERM INT
wait "$api"
code=$?
if [ -n "$engine" ]; then kill -TERM "$engine" 2>/dev/null; wait "$engine"; fi
exit "$code"
