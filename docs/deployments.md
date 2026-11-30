# Deployments

A deployment puts a web app online in one call, the way `wrangler deploy` or `netlify deploy` does. Its code comes from
a git repository, a folder already on a machine, or an upload. Loaner builds it on a machine of its own, starts it
and shares its port at a URL. Next.js, Astro, Vite, Hono, any Node app with a `start` script and plain static sites
need no settings; anything else says what to run in a `loaner.json`.

Decided on 2026-11-30. Previews are built; services, stable names and the CLI are next (Status, below).

## Status

| Step | What | State |
|---|---|---|
| 1 | The built-in `node` template (`TEMPLATES_BUILTIN=node`) | merged, #53 |
| 2 | Warm machines per template (`WARM_TEMPLATES=node:3`) | merged, #54 |
| 3 | The kit's CLI engine closes three gaps: following long calls, browser sign-in, raw REST in jobs | in progress, escalay/api-kit |
| 4 | Deployments as previews: the routes, MCP tools, pipeline and logs | merged, #55, #56 |
| 5 | Services: an app that keeps running, and deployments of kind `app` | next |
| 6 | Stable names that survive a redeploy | after 5 |
| 7 | The `loaner` CLI, the SDK methods and the examples | after 3 and 6 |

Each step is its own pull request and leaves Loaner working.

## Why

On 2026-11-30 an agent asked to "run a nice web app in React and serve it" got there through about 15 tool calls,
and only because it already knew the recipe:

| Step | What it cost | Why |
|---|---|---|
| Install Node | 163 s | the default machine has no Node; `install_app node` installed it from Debian |
| Write the app | 6 `write_file` calls | no way to send a folder in one call over MCP |
| `npm install` | 15 s, on every new machine | nothing cached |
| Serve it | 3 calls: a command with `timeoutSeconds: 0`, `wait_for_port`, `share_port` | the agent had to know the steps |
| Vite settings | `host: 0.0.0.0` and `allowedHosts: true` by hand | otherwise Vite refuses the shared host, silently |
| Afterwards | a random URL, a stop after 2 idle hours, the server gone after any Loaner redeploy | a server is a command, not a service |

With a deployment the same app is `deploy_app` and one `get_deployment` call.

## Decisions

- **Two kinds.** `preview` stops after `ttlMinutes` idle (120 by default), like any machine; visits to its URL count
  as use. `app` (step 5) keeps running: its start command restarts when it exits and after a Loaner restart, and its
  machine stays while the deployment exists.
- **Stable names** (step 6). A deployment named `focus` answers at `focus` in the shared-port host template
  (`focus-loaner.escalay.space` on the maintainers' server) and keeps that URL across redeploys. Until then each
  deploy gets a new random URL.
- **Three sources.** A git URL (with a ref, a folder for a monorepo, and a token for a private repository), a folder
  on one of the caller's machines (for an agent that wrote the app there), or a `.tar.gz` upload (the CLI and SDK
  pack a folder, respecting `.gitignore`).
- **CLI and MCP ship together**, both thin over the same routes.
- **The CLI is the kit's engine**, as decided in escalay/api-kit's decision 0003: `kit cli` copies it into
  `packages/sdk`, the command is `loaner` (a bin of `loaner-sdk`), and its sign-in verbs, environment names
  (`LOANER_URL`, `LOANER_API_KEY`) and exit codes are the engine's. Loaner adds `deploy`, `logs` and `open` as
  hand-written commands (the engine's jobs).
- **One machine per deployment.** It builds where it runs; there is no separate build machine.

## How a deployment runs

`runPipeline` (`apps/api/src/features/deployments/pipeline.ts`) runs these steps in order. Each step is recorded on
the deployment as it starts, so `get_deployment` always says where it is.

1. **machine:** a machine from the built-in `node` template (Node 26, git, pnpm 12, bun 1.4), taken from the warm
   set when one is ready. The server needs `TEMPLATES_BUILTIN=node`, or the step fails saying so.
2. **source:** the code goes into `~/app`.
   - Upload: the archive is unpacked there.
   - Machine: the folder is packed on the source machine (without `node_modules`) and unpacked there.
   - Git: `git clone --depth 1` (with `--branch` for a ref). A monorepo's `path` is cloned beside it and its folder
     copied in.
3. **detect:** the plan is read from `loaner.json`, `package.json` and the lockfile (`detect.ts`, next section).
4. **install** and **build:** run as commands in `~/app`, each with a 15-minute limit. The build runs with
   `NODE_ENV=production`.
5. **start:** the start command runs with no time limit, with `PORT`, `HOST=0.0.0.0` and `HOSTNAME=0.0.0.0`. A
   static plan runs the static server (`SERVE_MJS`, written to `~/.loaner/serve.mjs`).
6. **share:** once the port answers (within 90 s), it is shared and the deployment is `ready` with its `url`.

Every command keeps its output, so the logs (below) can show any step later.

## What to run

`planOf` in `detect.ts` decides, from the top of the app's folder:

| Found | Install | Build | Start |
|---|---|---|---|
| `loaner.json` | its `install`, else by lockfile | its `build`, else the `build` script | its `start`, or its `static` folder served |
| `next` | by lockfile | the `build` script, else `next build` | `next start -H 0.0.0.0 -p $PORT` |
| `astro` | by lockfile | the `build` script, else `astro build` | `dist/server/entry.mjs` when the build made a server, else `dist/` served |
| `vite`, no `start` script | by lockfile | the `build` script, else `vite build` | `dist/` served (no dev server, so no host check) |
| a `start` script (Hono, Express, plain Node) | by lockfile | the `build` script, if any | the `start` script |
| only an `index.html` | none | none | the folder served as it is |

The lockfile picks the manager: `pnpm-lock.yaml` runs `pnpm install --frozen-lockfile`, `bun.lock` or `bun.lockb`
runs `bun install --frozen-lockfile`, `package-lock.json` runs `npm ci`, and anything else `npm install`. The port is
3000 unless `loaner.json` sets `port`.

`loaner.json` holds any of `install`, `build`, `start`, `static` (a folder to serve) and `port`; it needs `start` or
`static`. A folder that fits no row fails at **detect** with a sentence saying what to add.

The static server answers files, serves `index.html` for a single-page app's routes (any path without an extension),
answers 404 for a missing file, and never serves a dot path (`.git`, `.env`; `.well-known` is allowed).

## The API

| Route | MCP tool | What |
|---|---|---|
| `POST /api/v1/deployments` | `deploy_app` | deploy, or deploy again, a name; answers 202 |
| `PUT /api/v1/deployments/{name}/archive` | none | the upload, after `upload: true`: a `.tar.gz` of up to 50 MB |
| `GET /api/v1/deployments/{name}?wait=25` | `get_deployment` | where it is; with `wait`, answers as soon as a build ends |
| `GET /api/v1/deployments` | `list_deployments` | the caller's deployments |
| `GET /api/v1/deployments/{name}/logs` | `deployment_logs` | the build log and the running app's log |
| `DELETE /api/v1/deployments/{name}` | `delete_deployment` | stops its machine and forgets it |

```json
POST /api/v1/deployments
{
  "name": "focus",
  "git": { "url": "https://github.com/acme/web", "ref": "main", "path": "apps/web", "token": "…" },
  "env": { "SITE_TITLE": "Focus" },
  "ttlMinutes": 120
}
```

- **name:** 3 to 40 lowercase letters, digits and dashes, starting and ending with a letter or digit.
- **Source:** exactly one of `git`, `machine` (`{ "id": "mch_…", "path": "~/app" }`, a running machine of the
  caller's) or `upload: true`.
- **status:** `waiting` (for its upload), `building` (`step` says which), `ready` (`url`), or `failed` (`step` and
  `error`, which ends with the last lines of the failing step's output).
- **Who sees it:** a key sees and changes only its own deployments; the admin key sees all.

## Logs

`GET …/{name}/logs` (`deployment_logs`) keeps the build and the running app apart:

- `build`: each step (source, install, build) with its state, exit code, end reason and last lines.
- `app`: the running app's output, its state (`lost` with the reason when it died), its last lines, `nextOffset`,
  and two links: `output` reads on from there by offset, and `follow` streams what it prints next
  (`Accept: text/event-stream`, like `tail -f`).
- `of=build` or `of=app` answers only one; `lines` sets how many last lines each shows (40 by default, 1,000 at
  most).

Both point at ordinary commands, so `read_output` and `GET /api/v1/commands/{id}/output` read any of them whole.

## Redeploys and failures

- **The same name again** builds the new version on a new machine. The old one keeps serving until the new one is
  ready, then its machine stops. A failed build leaves the old version serving.
- **A newer deploy of a name** supersedes one still building: the older stops at its next step and its machine
  stops.
- **A failure** before **start** stops the new machine. One at **start** or **share** keeps its machine for its logs
  until it idles out.
- **Delete** stops the serving machine, and a build in progress stops at its next step.

## Secrets

- **A git token** goes to the clone through the environment, never the command line a command record keeps. The
  clone's remote is reset to the URL without it, so `.git/config` never holds it, and git's error messages don't
  carry it.
- **`env` values** are kept with the deployment for its build and start; the API returns the names, never the
  values.
- **Dot files** (`.env`, `.git`) are never served by the static server. An app with its own server decides for
  itself what it serves.

## Still to build

### 5. Services

A machine gains services: a name, a command, a folder, an environment and a port, kept running by a supervisor.
Deployments of kind `app` run their start command as one; `preview` stays as it is. Services are internal at first:
public service routes and tools are a follow-up.

What the design has to hold:

1. **Everything a relaunch needs is stored:** command, folder, environment and port. Commands keep no environment
   today, and the plan lives only in memory during a deploy.
2. **After a Loaner restart, look before relaunching.** With the bundled engine the old process died with it (today
   such an app answers 502). On an outside engine (`DOCKER_ENGINES`) it may still hold the port, and a blind relaunch
   would loop on "address in use": check the port, clear a stale process, then start.
3. **The logs follow the live process.** Each relaunch is a new command, and the deployment's `start` entry moves to
   it, so `of=app` never shows a dead one.
4. **Relaunches are bounded:** a growing pause, and after repeated quick exits the deployment is `failed` with the
   last lines. No relaunch after a stop by the user, a delete, a machine stopping, or a replaced version's retirement.
5. **The idle reaper skips** a machine with a live service.
6. **No machine leaks.** At a swap the machine to retire is read from the stored deployment, not from the one read
   at deploy start, so two deploys ending together can't orphan one. A machine that failed at start or share keeps
   its idle timeout and gets no service.

Tests: a container-runtime deploy in the gate (the pipeline has none yet), and a relaunch after restart in
`test/adopt.test.ts`.

### 6. Stable names

- Shares gain an optional `name`: a DNS label of 3 to 40 characters that contains a dash or is under 24 characters
  long (so it can never look like a slug), not on a reserved list, held by one owner.
- `slugOf` reads a label of either shape, for routing and for `/api/ports/tls-ask`.
- A deployment holds its name. A redeploy moves the name to the new machine only once it answers, then retires the
  old machine.
- On the maintainers' server, contabo-1's `loaner-forward.yaml` and contabo-2's `loaner-ports` router accept
  `^[a-z0-9-]+-loaner\.escalay\.space$`, not only 24-character slugs.

### 7. The CLI and the SDK

- `kit cli` copies the engine into `packages/sdk`; `apps/api/scripts/commands.ts` writes `commands.json` with
  `cliSnapshot`, so `loaner help` works signed out.
- Every MCP tool becomes a command (`loaner deployment list`, `loaner machine create`…). Hand-written:
  `deploy [folder] --name --preview --env-file`, `logs <name> [--follow]`, `open <name>`.
- Sign-in: `loaner auth login <url>` in a browser (or the device flow when no browser opens), or
  `LOANER_URL` and `LOANER_API_KEY` in CI.
- The SDK gains `deployments.create/get/list/logs/delete` and `deploy(folder, options)`, which packs the folder
  (`git ls-files -co --exclude-standard` inside a repository, else everything but `node_modules`, `.git` and
  `.env*`).
- Examples `examples/deploy-{hono,next,astro}/`: Hono in the gate, the others with `SLOW_EXAMPLES=1`.

### Done means

- `loaner deploy examples/deploy-hono --name hono-check` answers 200 at its URL.
- A redeploy keeps the URL.
- After a Loaner restart, the app answers again within a minute.
- `--preview` stops after its TTL.
- A broken build leaves the previous version serving.
- A fresh agent over Yardhand deploys the Focus app from the 2026-11-30 transcript with `deploy_app` and doesn't
  stall (the `loaner-agent-test` skill).
- The same deploy works at `https://<name>-loaner.escalay.space` once released.

## Limits

- Node apps only for now; Python would follow the same shape with its own template.
- `yarn.lock` isn't read: such an app installs with `npm install`.
- An upload is a gzip `.tar.gz` of up to 50 MB.
- A machine source leaves out `node_modules` and must be a running machine of the caller's.
- Until step 5, an app stops when the Loaner restarts or updates, and answers 502 until it is deployed again.
