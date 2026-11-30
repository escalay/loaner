# Machines API

Disposable Linux machines for agents and code, self-hosted: containers on its own Docker engine (native speed,
templates from any image, gVisor if you want it) and Linux kernels compiled to wasm, behind one API, an MCP server at
`/mcp`, a guide for agents at `/llms.txt` and a TypeScript SDK (`packages/sdk`). Built on
[api-kit](https://github.com/escalay/api-kit).

## Start

```bash
pnpm install && pnpm test && pnpm dev                 # wasm machines, in this process, no key needed
DRIVERS=docker,unkernel pnpm dev                      # containers on this box's Docker engine too
docker compose up -d --build                          # from the repository root: the one image, at :4400
```

## Deploy (one image, e.g. on Coolify)

The image (`apps/machines-api/Dockerfile`, built from the repository root) holds the API, its own Docker engine and
gVisor. One container, one volume:

```bash
docker run -d --privileged -p 80:80 -v machines:/state \
  -e ADMIN_KEY=… -e PUBLIC_HOST=machines.example.com machines-api
```

On Coolify:

1. A new resource from this repository: build pack **Dockerfile**, base directory `/`, Dockerfile
   `apps/machines-api/Dockerfile`, port **80**. (Or **Docker Compose** with `compose.yaml`.)
2. **Custom Docker Options:** `--privileged`. It is what lets the image run its own engine; without it the box serves
   wasm machines only, and its log says so.
3. **Persistent storage:** a volume at `/state`. It holds the machine records, logs, snapshots, templates and the
   engine's images and containers, so machines come back after a redeploy (their files kept, processes restarted).
4. **Environment** (secrets from Infisical):

| Setting | What it does |
|---|---|
| `ADMIN_KEY` | The box's key: sees everything, makes keys for apps (`POST /api/keys`), approves agents' sign-ins. Required: the image asks for keys (`AUTH=keys`). |
| `PUBLIC_HOST` | The box's own host name (`machines.example.com`): MCP answers only there and on localhost. |
| `ADDRESS_HEADER` | The header your proxy puts the caller's address in (`cf-connecting-ip` behind Cloudflare), so sign-in limits count each caller, not the proxy. Only when the box is reachable through that proxy alone. |
| `OAUTH_SIGNING_KEY` | Lets MCP clients (Claude, ChatGPT…) sign in by themselves, each approved with the admin key. `npx @escalay/kit env` makes one. |
| `PORTS_DOMAIN` | Where shared ports live: `<slug>.<PORTS_DOMAIN>`. Needs a wildcard DNS record `*.<PORTS_DOMAIN>` to the box, on the app's domains in Coolify (`https://*.machines.example.com`), with a certificate for it (DNS challenge, or Cloudflare's proxy). Unset: the box's own host. |
| `MAX_MACHINES`, `MACHINE_MEMORY_MIB`, `MACHINE_DISK_MIB` | How many machines at once (16 in the image's compose), and each one's default memory and disk. |
| `DOCKER_RUNTIME` | `runsc` runs every container machine under gVisor: a stronger wall for strangers' code, a little slower. |
| `DRIVERS` | `docker,unkernel` (the default when its engine is up): which runtimes it offers, the first by default. |

5. Health check: `/api/health`. Then `curl -H "authorization: Bearer $ADMIN_KEY" https://machines.example.com/api/v1/runtimes`.

More room later: point it at other engines (`DOCKER_ENGINES`, a comma-separated list) or run several engines beside
it (`compose.engines.yaml`); new machines go to the least busy.

`AGENTS.md` has the commands, the layers, the layout and how changes ship.
