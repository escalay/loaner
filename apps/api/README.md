# Loaner API

The server: disposable Linux machines for agents and code, self-hosted. Containers on its own Docker engine (native
speed, templates from any image, gVisor if you want it) and Linux kernels compiled to wasm, behind one API, an MCP
server at `/mcp`, a guide for agents at `/llms.txt` and docs at `/docs`. The TypeScript SDK is `packages/sdk` (npm
`loaner`). Built on [api-kit](https://github.com/escalay/api-kit). The [repository's README](../../README.md) is the
place to start; this page is every setting.

## Develop

```bash
pnpm install && pnpm test && pnpm dev                 # wasm machines, in this process, no key needed
DRIVERS=docker,unkernel pnpm dev                      # containers on this machine's Docker engine too
```

## Deploy

The image, `ghcr.io/escalay/loaner`, holds the API, its own Docker engine and gVisor: one container, one volume. The
Docker Compose install in [deploy/compose](../../deploy/compose) adds the updater and optional HTTPS; the repository's
README walks through it. Without Compose:

```bash
docker run --rm ghcr.io/escalay/loaner keys > .env    # ADMIN_KEY and OAUTH_SIGNING_KEY, once
docker run -d --privileged -p 80:80 -v loaner:/state --env-file .env \
  -e PUBLIC_HOST=loaner.example.com ghcr.io/escalay/loaner
```

On Coolify:

1. A new resource from the image `ghcr.io/escalay/loaner:<version>`, port **80**. (Or build it from this
   repository: base directory `/`, Dockerfile `apps/api/Dockerfile`.)
2. **Custom Docker Options:** `--privileged`. It is what lets the image run its own engine; without it the box serves
   wasm machines only, and its log says so.
3. **Persistent storage:** a volume at `/state`. It holds the machine records, artifacts and their data, logs, snapshots, templates and the
   engine's images and containers, so machines come back after a redeploy (their files kept, processes restarted).
   What to back up: [docs/backups.md](../../docs/backups.md).
4. **Environment** (keep the keys with your other secrets):

| Setting | What it does |
|---|---|
| `ADMIN_KEY` | The box's key: sees everything, makes keys for apps (`POST /api/keys`), approves agents' sign-ins. Required: the image asks for keys (`AUTH=keys`). |
| `PUBLIC_HOST` | The box's own host name (`loaner.example.com`): MCP answers only there and on localhost. |
| `ADDRESS_HEADER` | The header your proxy puts the caller's address in (`cf-connecting-ip` behind Cloudflare), so sign-in limits count each caller, not the proxy. Only when the box is reachable through that proxy alone. |
| `OAUTH_SIGNING_KEY` | Lets MCP clients (Claude, ChatGPT…) sign in by themselves, each approved with the admin key. `npx @escalay/kit env` makes one. |
| `PORTS_DOMAIN` | Where shared ports live: `<slug>.<PORTS_DOMAIN>`. Unset: `<slug>.<PUBLIC_HOST>`. The names need a wildcard DNS record to the box (`*.<PORTS_DOMAIN>` or `*.<PUBLIC_HOST>`) and certificates: the compose file's Caddy gets one per shared host on its first visit (`--profile https`), or one wildcard certificate through Cloudflare (`--profile https-wildcard`). Behind another proxy, it asks `GET /api/ports/tls-ask?domain=<host>` before it gets a certificate on demand: 200 only for a host shared now. |
| `PORTS_HOST` | Where shared ports live when they can't nest under one domain: a host with `{slug}` in it, such as `{slug}-ports.example.com`, for a Cloudflare zone whose free certificate covers only one level (`*.example.com`). Wins over `PORTS_DOMAIN`. |
| `ARTIFACT_VERSIONS` | How many versions of each artifact are kept to go back to (50). |
| `DATA_MAX_MIB` | The most one artifact's or deployed app's database may hold, in MiB (100). |
| `DATA_ORIGIN` | Where a machine reaches this API, for a deployed app's data and for looking at an artifact, when that isn't `https://<PUBLIC_HOST>`: for a local run, `http://host.docker.internal:4400`. |
| `MAX_MACHINES`, `MACHINE_MEMORY_MIB`, `MACHINE_DISK_MIB` | How many machines at once (8, or 16 with the release's compose file), and each one's default memory and disk. |
| `WARM_MACHINES` | How many default machines (default runtime, Debian, default size) to keep booted ahead: 0, or 10 with the release's compose file (about 8.5 MB each while they wait). A plain `POST /api/v1/machines` takes one instead of booting and another boots behind it; a create that asks for something else, or a burst bigger than the warm set, boots as usual. They count in `MAX_MACHINES` and give their slot up to any boot that needs it. |
| `TEMPLATES_BUILTIN` | Loaner's own templates to build at start and keep, comma-separated: `node` (Node 26 with npm, pnpm and bun) and `browser` (Chromium, which `look_at_artifact` uses and otherwise builds at the first look). None by default; `node` with the release's compose file. Every key can start machines from them; none can delete them. A template made here under the same name keeps it. |
| `WARM_TEMPLATES` | Machines kept booted ahead from container templates, `name:count` comma-separated (`node:3`): a create from that template, at the default size, takes one instead of booting. They count in `MAX_MACHINES` with `WARM_MACHINES` and give their slots up to a boot that needs one; a template built again or deleted drops its warm machines. None by default; `node:3` with the release's compose file. |
| `DOCKER_RUNTIME` | `runsc` runs every container machine under gVisor: a stronger wall for strangers' code, a little slower. |
| `LOANER_UPDATE_HOOK`, `LOANER_UPDATE_HOOK_TOKEN` | Where no updater runs (Coolify): the platform's deploy hook, called for an update (Coolify's restart URL with `?latest=true`, and an API token allowed to deploy). [docs/updates.md](../../docs/updates.md) |
| `LOANER_UPDATE_CHECK`, `LOANER_AUTO_UPDATE`, `LOANER_UPDATE_URL` | The daily check for a newer release (`off` stops it), installing one by itself through the updater (`on`), and where the check asks. |
| `LOANER_TELEMETRY` | `off` stops the daily anonymous usage report ([docs/telemetry.md](../../docs/telemetry.md)). |
| `DRIVERS` | `docker,unkernel` (the default when its engine is up): which runtimes it offers, the first by default. |

5. Health check: `/api/health`. Then `curl -H "authorization: Bearer $ADMIN_KEY" https://loaner.example.com/api/v1/runtimes`.

More room later: point it at other engines (`DOCKER_ENGINES`, a comma-separated list) or run several engines beside
it (`deploy/engines/compose.yaml`); new machines go to the least busy.

`AGENTS.md` has the commands, the layers, the layout and how changes ship.
