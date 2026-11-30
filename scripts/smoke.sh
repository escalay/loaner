#!/usr/bin/env bash
# The self-hosting path, end to end, against an image: keys from the image itself, deploy/compose's file, a machine
# made over the API with the admin key, a command run in it, the 401 without a key, and a port shared through the
# file's Caddy over HTTPS (SMOKE_HTTPS=0 skips that). Removes everything it made.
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
printf 'LOANER_PORT=%s\nLOANER_UPDATER=0\nLOANER_TELEMETRY=off\nLOANER_UPDATE_CHECK=off\nPUBLIC_HOST=loaner.test\n' "$port" >> .env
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

shared=skipped
if [ "${SMOKE_HTTPS:-1}" = 1 ]; then
  # The file's on-demand Caddy as shipped, but issuing from its own CA (no public DNS points at a test box)
  https_port=${SMOKE_HTTPS_PORT:-4498}
  { printf 'services:\n  caddy:\n    ports: !override\n      - "127.0.0.1:%s:443"\nconfigs:\n  caddy-on-demand:\n    content: |\n' "$https_port"
    docker compose -p "$project" --profile https config --format json | jq -r '.configs["caddy-on-demand"].content' \
      | sed 's/^{$/{\n  local_certs/' | sed 's/^/      /'; } > override.yml
  mv override.yml compose.override.yml
  LOANER_IMAGE=$image docker compose -p "$project" --profile https up -d caddy
  # The sample server of the API's docs: answers "hello" on port 8000
  cmd='perl -MIO::Socket::INET -e '"'"'my $s = IO::Socket::INET->new(LocalAddr => "0.0.0.0", LocalPort => 8000, Listen => 5, ReuseAddr => 1) or die $!; while (my $c = $s->accept) { sysread $c, my $r, 4096; print $c "HTTP/1.0 200 OK\r\ncontent-type: text/plain\r\n\r\nhello\n"; close $c }'"'"
  server=$(jq -n --arg cmd "$cmd" '{cmd: $cmd, wait: 0, timeoutSeconds: 0}')
  call -X POST "$base/api/v1/machines/$id/commands" -d "$server" >/dev/null
  call "$base/api/v1/machines/$id/ports/8000?wait=25" | jq -e .listening >/dev/null || { echo "the server never listened" >&2; exit 1; }
  url=$(call -X POST "$base/api/v1/machines/$id/ports/8000/share" | jq -r .url)
  host=${url#https://}
  [[ $host =~ ^[a-z0-9]{24}\.loaner\.test$ ]] || { echo "unexpected share URL: $url" >&2; exit 1; }
  page=
  for _ in $(seq 1 30); do
    page=$(curl -sk --resolve "$host:$https_port:127.0.0.1" "https://$host:$https_port/" || true)
    [ "$page" = hello ] && break
    sleep 2
  done
  [ "$page" = hello ] || { echo "the shared port didn't answer through Caddy: '$page'" >&2; docker compose -p "$project" logs caddy | tail -30; exit 1; }
  # A name nobody shared gets no certificate: Loaner's check refuses it, so the handshake fails
  stranger=abcdefghijklmnopqrstuvwx.loaner.test
  if curl -sk --max-time 10 --resolve "$stranger:$https_port:127.0.0.1" "https://$stranger:$https_port/" >/dev/null; then
    echo "Caddy served a host nobody shared" >&2; exit 1
  fi
  shared='a shared port over HTTPS, a stranger refused'
fi

[ "$(call -X DELETE -o /dev/null -w '%{http_code}' "$base/api/v1/machines/$id")" = 200 ] || { echo "delete failed" >&2; exit 1; }
echo "smoke: ok ($image: health, 401 without a key, a container machine, a command, $shared, a delete)"
