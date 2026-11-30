#!/usr/bin/env bash
# Records docs/assets/demo.gif: a Loaner from IMAGE (default: the latest release) on a network of its own, warmed up
# so its machine images are built, then VHS typing `node demo.ts` beside it. Removes everything it made.
#   bash docs/assets/demo/record.sh            IMAGE=loaner:local bash docs/assets/demo/record.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
image=${IMAGE:-ghcr.io/escalay/loaner:latest}
net=loaner-demo-$$
key=$(head -c 24 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9' | head -c 32)
cleanup() { docker rm -f "$net-api" >/dev/null 2>&1 || true; docker volume rm "$net-state" >/dev/null 2>&1 || true; docker network rm "$net" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker network create "$net" >/dev/null
docker run -d --name "$net-api" --network "$net" --network-alias loaner --privileged -v "$net-state:/state" \
  -e ADMIN_KEY="$key" -e PUBLIC_HOST=loaner.example.com -e LOANER_TELEMETRY=off -e LOANER_UPDATE_CHECK=off "$image" >/dev/null
call() { docker run --rm --network "$net" curlimages/curl:8.11.1 -fsS -H "authorization: Bearer $key" -H 'content-type: application/json' "$@"; }
for _ in $(seq 1 90); do call http://loaner/api/health >/dev/null 2>&1 && break; sleep 2; done
# A first container machine builds the machine images (about a minute); the recording shouldn't wait for that
id=$(call -X POST http://loaner/api/v1/machines -d '{"runtime":"container"}' | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
call -X DELETE "http://loaner/api/v1/machines/$id" >/dev/null

docker build -q -t loaner-demo-vhs "$here" >/dev/null
docker run --rm --network "$net" -e LOANER_URL=http://loaner -e LOANER_KEY="$key" \
  -v "$here/demo.ts:/demo/demo.ts:ro" -v "$here/demo.tape:/demo.tape:ro" -v "$here/..:/out" loaner-demo-vhs /demo.tape
echo "recorded $(cd "$here/.." && pwd)/demo.gif"
