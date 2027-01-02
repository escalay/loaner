# Deployments

A deployment puts a web app online in one call, the way `wrangler deploy` or `netlify deploy` does. Its code comes from
a git repository, a folder already on a machine, or an upload. Loaner builds it on a machine of its own, starts it
and shares its port at a URL. Next.js, Astro, Vite, Hono, any Node app with a `start` script and plain static sites
need no settings; anything else says what to run in a `loaner.json`.

Decided on 2026-11-30, shipped in 0.5.0 on 2026-12-01 and live at `loaner.escalay.space`.

## Status

| Step | What | State |
|---|---|---|
| 1 | The built-in `node` template (`TEMPLATES_BUILTIN=node`) | merged, #53 |
| 2 | Warm machines per template (`WARM_TEMPLATES=node:3`) | merged, #54 |
| 3 | The kit's CLI engine closes three gaps: following long calls, browser sign-in, raw REST in jobs | released, kit 1.45.0 |
| 4 | Deployments as previews: the routes, MCP tools, pipeline and logs | merged, #55, #56 |
| 5 | Supervision: an app kept running, and deployments of kind `app` | merged, #58 |
| 6 | Stable names that survive a redeploy | merged, #60 |
| 7 | The `loaner` CLI, the SDK methods and the examples | merged, #62, #63, #64; the guide #66 |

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

- **Two kinds.** `preview` (the default) stops after `ttlMinutes` idle (120 by default), like any machine; visits to
  its URL count as use. `app` keeps running until it is deleted: its machine never idles out. Both are supervised:
  their app starts again when it exits and after a Loaner restart.
- **Stable names.** A deployment named `focus` answers at `focus` in the shared-port host template
  (`focus-loaner.escalay.space` on the maintainers' server) and keeps that URL across redeploys. A name is 3 to 40
  lower-case letters, digits and dashes; one of 24 or more has a dash, so it never looks like a machine share's
  random slug, and a few words (`api`, `www`, `admin`, `login`, `loaner` and the like) are reserved. The deployment's
  name is held by one owner, so its URL is too.
- **Three sources.** A git URL (with a ref, a folder for a monorepo, and a token for a private repository), a folder
  on one of the caller's machines (for an agent that wrote the app there), or a `.tar.gz` upload (the CLI and SDK
  pack a folder, respecting `.gitignore`).
- **CLI and MCP ship together**, both thin over the same routes.
- **The CLI is the kit's engine**, as decided in escalay/api-kit's decision 0003: `kit cli --sdk packages/sdk`
  puts it into `packages/sdk`, the command is `loaner` (a bin of `loaner-sdk`), and its sign-in verbs, environment names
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

The Node is the machine's (26) unless the app asks for another (`toolchain.ts`): the first of `.node-version`,
`.nvmrc`, `.tool-versions`, package.json's `volta.node` and `devEngines.runtime`, then `engines.node` (`lts/*` and
`lts/<name>` work; in a git monorepo the repository's top counts when the app's folder has none). When Node 26 doesn't
satisfy it, the install step fetches the newest release that does from nodejs.org, checks it against its
`SHASUMS256.txt`, and puts it first on the PATH of every command after it, the app's own start included; a pin that
no release matches fails the step and names the file. A `pnpm-lock.yaml` older than `9.0` installs the pnpm that wrote
it (`6.x` takes pnpm 8, `5.4` pnpm 7, older pnpm 6); a `packageManager: "pnpm@…"` pin needs nothing, as pnpm
switches to it itself. The install log's first lines say which Node, npm and pnpm it used.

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
  "kind": "app"
}
```

- **name:** 3 to 40 lowercase letters, digits and dashes, starting and ending with a letter or digit.
- **kind:** `preview` (the default, with `ttlMinutes`, 5 to 1,440, 120 by default) or `app`.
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
  ready: its name moves to the new machine once the new version answers, then the old machine stops. The URL
  answers throughout. A failed build leaves the old version serving.
- **A newer deploy of a name** supersedes one still building: the older stops at its next step and its machine
  stops.
- **A failure** before **start** stops the new machine. One at **start** or **share** keeps its machine for its logs
  until it idles out. Either way the version that served before goes on serving, supervised.
- **At a swap** the machine to retire is read from the stored deployment, so two deploys ending together can't leave
  one running unseen.
- **Delete** ends its URL and stops the serving machine, and a build in progress stops at its next step.

## Secrets

- **A git token** goes to the clone through the environment, never the command line a command record keeps. The
  clone's remote is reset to the URL without it, so `.git/config` never holds it, and git's error messages don't
  carry it.
- **`env` values** are kept with the deployment for its build and start; the API returns the names, never the
  values.
- **Dot files** (`.env`, `.git`) are never served by the static server. An app with its own server decides for
  itself what it serves.

## Data

A deploy with `data: true` gives the app's server a document database kept apart from its machine, so it is still there
after the next deploy. It is the one artifacts have ([artifacts.md](artifacts.md)), with the app's server as its only
user. `LOANER_DATA_URL` and `LOANER_DATA_TOKEN` are set for its build and start; `dataClient()` from `loaner-sdk/data`
reads them. The token opens that database and nothing else, stays the same across deploys, and ends with `data: false`
or the deployment. Its machine's network rules name Loaner's own address, which may be a private one.

## A password

`password` on a deploy, or `PUT /api/v1/urls/{name}/password` later, asks every visitor for it before the app hears of the
request. It stays across deploys of the name and goes with the deployment. Loaner takes its own cookie and header off the
request, so the app never sees them. Under `features/urls/`.

## Supervision


`superviseDeployments` (`supervisor.ts`) looks at every deployment each 5 s:

- **Its app ended** (it exited, crashed, was killed, or a Loaner restart lost it): it starts again on the same
  machine, as a new command that the deployment's `start` entry, and so `of=app` logs, then point at.
- **A stale process can't block it.** Each start writes its process group to `~/.loaner/app.pid`, and the next start
  stops that group first: on an engine that outlived a Loaner restart, the old process would still hold the port.
- **Quick exits back off.** An app that ends within 30 s of starting waits 1, 2, 4, 8, then 16 s before the next try;
  after five quick exits in a row the deployment is `failed` at `start` and isn't started again until it is
  deployed again. One that ran longer starts again at once.
- **The serving version stays supervised** while a new one builds, and after a new one failed.
- **An `app` keeps its machine in use**, so the idle reaper never stops it; a `preview` gets no such help.
- **Nothing starts it again** once it is deleted (the record goes before the machine stops), while its machine is
  stopping, or while a new version is at its start or share step.

Supervision is internal: public service routes and tools for any machine are a follow-up.

## Still to build

### 6. Stable names: rollout

Built: a deployment's port is shared under its name, moved to the new machine at the swap, and unshared when it is
deleted. On the maintainers' server, contabo-1's `loaner-forward.yaml` and contabo-2's `loaner-ports` router accept
`^[a-z0-9-]+-loaner\.escalay\.space$` since 0.5.0: the Hono example deployed there from npm answered at
`https://hono-check-loaner.escalay.space` and kept answering through a redeploy.

### 7. The CLI and the SDK

- The kit's engine sits in `packages/sdk/cli/engine`. A newer one is one command from the repository's top:
  `npx @escalay/kit@latest cli --sdk packages/sdk --update` (kit 1.46.0 or later; `--sdk` because Loaner's SDK is its
  own package, not `apps/api/sdk`), then `apps/api/test/cli.test.ts` must pass. `pnpm -C apps/api commands` writes `commands.json` with `cliSnapshot`, so `loaner help` works
  signed out, and `apps/api/test/cli.test.ts` fails when it is out of date.
- `loaner deploy` makes an `app` (kept running); `--preview` makes a preview. Its name defaults to package.json's
  `name` without its scope, else the folder's.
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
- After a Loaner restart, the app answers again within a minute (checked: within 10 s on a local image).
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
- An app is down for the few seconds between its end and its next start, and for a Loaner restart.
