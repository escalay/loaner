#!/usr/bin/env bash
# Records docs/assets/demo.gif: a Loaner from IMAGE (default: the latest release) on a network of its own, warmed up
# so its machine images and the demo's Playwright template are built, then VHS typing `node demo.ts` beside it.
# Removes everything it made.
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
examples=$(cd "$here/../../../examples" && pwd)
vhs() { docker run --rm --network "$net" -e LOANER_URL=http://loaner -e LOANER_KEY="$key" -v "$here/demo.ts:/demo/demo.ts:ro" \
  -v "$examples:/demo/examples:ro" -v "$here/demo.tape:/demo.tape:ro" -v "$here/..:/out" "$@"; }
# The Playwright template takes minutes to build the first time: built now, so the recording finds it ready
vhs --entrypoint node loaner-demo-vhs --input-type=module -e "
  const { loanerClient } = await import('loaner-sdk')
  const { ensureTemplate } = await import('/demo/examples/data-analysis.ts')
  const { TEMPLATES } = await import('/demo/examples/fix-with-a-browser.ts')
  await ensureTemplate(loanerClient({ url: process.env.LOANER_URL, key: process.env.LOANER_KEY }), TEMPLATES.container)"
vhs loaner-demo-vhs /demo.tape
echo "recorded $(cd "$here/.." && pwd)/demo.gif"
