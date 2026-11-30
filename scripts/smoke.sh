#!/usr/bin/env bash
# The self-hosting path, end to end, against an image: keys from the image itself, deploy/compose's file, a machine
# made over the API with the admin key, a command run in it, and the 401 without a key. Removes everything it made.
#   APP_IMAGE=loaner:local bash scripts/smoke.sh
# selfhost-kit release@1.2.1 (the release workflow runs this before it pushes an image)
set -euo pipefail
image=${APP_IMAGE:?set APP_IMAGE to the image to test}
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
project=loaner-smoke-$$
port=${SMOKE_PORT:-4499}
cleanup() { (cd "$work" && docker compose -p "$project" down -v --remove-orphans >/dev/null 2>&1) || true; rm -rf "$work"; }
trap cleanup EXIT

cp "$root/deploy/compose/docker-compose.yml" "$work/"
cd "$work"
docker run --rm "$image" keys > .env
grep -q '^ADMIN_KEY=' .env && grep -q '^OAUTH_SIGNING_KEY=' .env || { echo "keys printed no ADMIN_KEY or OAUTH_SIGNING_KEY" >&2; exit 1; }
printf 'LOANER_PORT=%s\nLOANER_UPDATER=0\nLOANER_TELEMETRY=off\nLOANER_UPDATE_CHECK=off\n' "$port" >> .env
LOANER_IMAGE=$image docker compose -p "$project" up -d loaner

base=http://127.0.0.1:$port
for _ in $(seq 1 90); do curl -fsS "$base/api/health" >/dev/null 2>&1 && break; sleep 2; done
curl -fsS "$base/api/health" | grep -q '"status":"ok"' || { docker compose -p "$project" logs loaner | tail -40; exit 1; }

key=$(sed -n 's/^ADMIN_KEY=//p' .env)
call() { curl -sS -H @<(printf 'authorization: Bearer %s\n' "$key") -H 'content-type: application/json' "$@"; }
[ "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/v1/machines")" = 401 ] || { echo "no key was not a 401" >&2; exit 1; }

machine=$(call -X POST "$base/api/v1/machines" -d '{"name":"smoke","runtime":"container"}')
id=$(echo "$machine" | jq -r .id)
[ "$id" != null ] || { echo "no machine: $machine" >&2; docker compose -p "$project" logs loaner | tail -40; exit 1; }
run=$(call -X POST "$base/api/v1/machines/$id/commands" -d '{"cmd":"echo smoke-ok && uname -s","wait":25}')
echo "$run" | jq -e '.exitCode == 0 and (.output.tail | contains("smoke-ok"))' >/dev/null || { echo "command failed: $run" >&2; exit 1; }
[ "$(call -X DELETE -o /dev/null -w '%{http_code}' "$base/api/v1/machines/$id")" = 200 ] || { echo "delete failed" >&2; exit 1; }
echo "smoke: ok ($image: health, 401 without a key, a container machine, a command, a delete)"
