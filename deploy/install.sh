#!/bin/sh
# Installs Loaner with Docker Compose in ./loaner (or $LOANER_DIR): the latest release's compose file, an admin key
# and an OAuth signing key made once, then started and checked. With a domain, Caddy gets its certificates:
#   curl -fsSL https://raw.githubusercontent.com/escalay/loaner/main/deploy/install.sh | sh
#   curl -fsSL https://raw.githubusercontent.com/escalay/loaner/main/deploy/install.sh | PUBLIC_HOST=loaner.example.com sh
# Run it again to start an install that already exists; it never replaces its keys.
set -eu
dir=${LOANER_DIR:-loaner}
compose_url=${LOANER_COMPOSE_URL:-https://github.com/escalay/loaner/releases/latest/download/docker-compose.yml}
say() { printf '\033[32m›\033[0m %s\n' "$*"; }
fail() { printf '\033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || fail "Docker isn't installed: https://docs.docker.com/engine/install/"
docker info >/dev/null 2>&1 || fail "Docker is installed but not running, or this user can't reach it (try sudo)."
docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 is missing: https://docs.docker.com/compose/install/"

mkdir -p "$dir" && cd "$dir"
say "compose file from $compose_url"
curl -fsSL -o docker-compose.yml "$compose_url"
if [ -f .env ] && grep -q '^ADMIN_KEY=.' .env; then
  say "keeping the keys in $(pwd)/.env"
else
  say "making an admin key and an OAuth signing key in $(pwd)/.env"
  # No stdin for it: piped into sh, the rest of this script is stdin, and it would be read away
  docker compose run --rm --no-deps -T loaner keys > .env < /dev/null
  chmod 600 .env
fi
if [ -n "${PUBLIC_HOST:-}" ]; then
  grep -q '^PUBLIC_HOST=' .env && sed -i.bak "s|^PUBLIC_HOST=.*|PUBLIC_HOST=$PUBLIC_HOST|" .env && rm -f .env.bak \
    || echo "PUBLIC_HOST=$PUBLIC_HOST" >> .env
  say "starting it at https://$PUBLIC_HOST (its DNS, and *.$PUBLIC_HOST for shared ports, must point here)"
  docker compose --profile https up -d
  base=https://$PUBLIC_HOST
else
  say "starting it on this machine"
  docker compose up -d
  base=http://localhost:${LOANER_PORT:-4400}
fi

say "waiting for it to answer (a first start builds its machine images, about a minute)"
for _ in $(seq 1 90); do
  curl -fsS "http://127.0.0.1:${LOANER_PORT:-4400}/api/health" >/dev/null 2>&1 && break
  sleep 2
done
curl -fsS "http://127.0.0.1:${LOANER_PORT:-4400}/api/health" >/dev/null 2>&1 || fail "it didn't come up: docker compose -f $(pwd)/docker-compose.yml logs loaner"
say "Loaner is up: $base/docs"
say "the admin key is ADMIN_KEY in $(pwd)/.env; agents connect at $base/mcp"
