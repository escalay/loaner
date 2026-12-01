# Loaner

An agent-ready HTTP API built on [api-kit](https://github.com/escalay/api-kit) (the standard: its
`docs/STANDARD.md`). Every route is documented OpenAPI, every answer HAL, every error problem+json, and every route
an MCP tool.

## Commands

`pnpm install` · `pnpm test` · `pnpm typecheck` · `pnpm lint` (oxlint) · `pnpm format` (oxfmt) · `pnpm guide` (after editing `guide/`) · `npx @escalay/kit brand` (after editing `brand/`; needs `pnpm add -D @resvg/resvg-js`; text in the OG card and the monogram takes this machine's sans-serif font)

- `pnpm dev`: the API on Node at http://localhost:4400 (`/docs`, `/llms.txt`, `/mcp`)
- `npx skills add escalay/api-kit -y` (`-y`, or the installer stops to ask): the kit's skills for your coding agent: `api-kit-build` (parts, who may see what, a newer kit), `api-kit-feature` (a feature, its switch), `api-kit-review` (is it ready for agents), `api-kit-cli` (the command line, every `kit` command), `api-kit-skills` (this product's own skills). It skips `api-kit-part` (for the kit's own repository) and `npm-release` (for a repository that publishes to npm: `npx skills add escalay/api-kit --skill npm-release -y` adds it)

A new feature: `npx @escalay/kit feature <plural-name> --fields "name:string minutes:int tags:string[] notes:text?"`
(its own fields in every file, `status:enum(to-read|done)` for fixed values; `kit feature --help` lists the types, `--singular`, `--no-remove` and `--under <parent>` for one inside another), then fill in what is its own. Removing one (the
`notes` sample): `npx @escalay/kit feature --remove notes` (its folder, its lines in `src/features/index.ts` and
`catalog.ts`), then on Workers `pnpm migrations` (it removes the feature's files). A PATCH schema never takes `.default()`: it would overwrite what a PATCH leaves out.

## Try it

Every route but discovery wants a key. `npx @escalay/kit key` prints one and its `API_KEYS=` line (the app keeps only
the hash). Keep both from one run: each run makes a new pair, and a key with another run's line is a 401.

- Node: `API_KEYS=dev:<hash> pnpm dev`, at http://localhost:4400
- Containers too: `DRIVERS=docker,unkernel pnpm dev` runs new machines on this box's Docker engine (OrbStack or
  Docker Desktop) and keeps `runtime: "wasm"` on offer. The first start builds the machine images (about a minute).
- The one image, built from this checkout: `pnpm image` at the repository root (deploy/compose's file with
  `compose.build.yml`, at http://localhost:4400; its settings in `deploy/compose/.env`). The image (`Dockerfile`, `container/start.sh`) starts its own Docker engine when it runs
  privileged (data in `/state/docker`, cgroup v2 set up as Docker's own dind does), else serves wasm machines only;
  on the way out it stops the API, then the engine. `README.md` has the deploy steps and every setting (Coolify).
- Auth: the image says `AUTH=keys`. `ADMIN_KEY` is the box's key (hashed at start into the fixed keys, named
  `admin`); with `OAUTH_SIGNING_KEY`, agents sign in by OAuth on `features/access/sign-in.ts`'s page, approved with
  the admin key, each client filed as `agent:<client>` so it reaches only what it made.
- Shared ports (`features/ports/share.ts`) are answered in `createApp`'s wrapped `fetch`, before auth. Where they
  live is one host template, read both ways by `portHosts` (URLs and routing can't disagree): `PORTS_HOST`
  (`{slug}-ports.example.com`), else `{slug}.<PORTS_DOMAIN>`, else `{slug}.` and the API's host. With a real
  `PUBLIC_HOST` a share is always `https://` under it, whichever way the API was called. `GET /api/ports/tls-ask?domain=`
  (also before auth, outside OpenAPI and MCP) answers 200 only for a host shared now: the compose file's Caddy asks it
  before every on-demand certificate. `scripts/smoke.sh` proves that path through the shipped Caddyfile.

Start it with `pnpm dev`, never `tsx src/server.ts` alone, which reads no `.env`. Stop it with Ctrl-C, or `kill -- -<its process group>`: `tsx watch` runs the server as a child, which killing the watcher's pid alone leaves listening.

Each setting, `OAUTH_SIGNING_KEY` (without it OAuth is off, and the app says so) and a wired part's own (`kit add … --wire`), is listed with how to make its value in:

- `.env.example`, which `pnpm dev` reads as `.env`

`npx @escalay/kit env --write` makes those files, a value for each and a key it prints once (in place of `kit key`),
then start the app as above. It never overwrites one: `kit env` prints the lines instead.

```bash
KEY=dev_…   # the key it printed
BASE=http://localhost:4400
curl -H "authorization: Bearer $KEY" "$BASE/api/features"
# MCP is stateless (no initialize, no session): the protocol version and the method go in headers and in the body's _meta
curl "$BASE/mcp" -H "authorization: Bearer $KEY" -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' -H 'mcp-protocol-version: 2026-07-28' -H 'mcp-method: tools/call' -H 'mcp-name: list_features' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_features","arguments":{},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

`tools/list` takes the same headers with `mcp-method: tools/list` and no `mcp-name`. `kit feature` and `feature --remove` keep these calls on the
first feature in `src/features/index.ts`.

## How changes ship

- `pnpm gate` is everything CI runs: `pnpm check` (types, lint, format) and `pnpm test`.
  `git push` runs it first (`.githooks/pre-push`; `--no-verify` skips it once). When it fails: `pnpm format`,
  `pnpm migrations` (Workers), then the error it names.
- A change goes in through a pull request whose title is a Conventional Commit (`feat: add notes`,
  `fix(notes): keep the order`): CI checks it, and the pull request is squash-merged, so the title is the commit on
  `main`. Merge only when every check is green. `npx @escalay/kit repo apply` sets the repository up that way once
  it is on GitHub (merges, auto-merge, a read-only Actions token, security alerts, the rules for `main`), and
  `kit repo check` reports what drifted.
- Dependabot opens one grouped pull request a month per ecosystem, for versions out at least a week, and security
  fixes at once. Merge it when green; a red one found a real break, so fix it there and never merge it red.
- CI's actions are pinned to commit SHAs with the version in a comment; Dependabot moves them. A new action is pinned
  the same way, and the `workflows / lint` check (actionlint, zizmor) must stay green. `workflows`, `secrets` and
  `title` call escalay/.github's shared workflows, pinned the same way.
- Once the repository is public, CodeQL (`codeql.yml`), OpenSSF Scorecard (`scorecard.yml`) and CI's `dependencies`
  job (dependency review) run too; while it is private they are skipped, since GitHub's free plan offers them on public
  repositories only. None is a required check. Findings are under Security › Code scanning; fix a CodeQL alert like a
  failing test. `scorecard.yml` publishes its results, so keep its job to the steps it has: no `run` steps or env.

## Layers

Three layers. Features build on the kit and run on the drivers; a driver imports neither (`test/architecture.test.ts`
fails on a wrong import):

| Layer | Folder | What it is |
|---|---|---|
| The standard | `src/kit/` | the house API kit: problems, HAL, pages, MCP, events, webhooks, keys |
| The product | `src/features/` | machines, commands, files, ports, network rules, access: everything a caller sees |
| The compute | `src/drivers/` | what runs a machine. Features see only `drivers/index.ts` (`Driver`, `Guest`, `Capabilities`) and `drivers/policy.ts` (the network policy). Only `app.ts` names a driver |

Two drivers today, picked by `DRIVERS` (`unkernel`, `docker`, or both; the first takes machines that don't ask for a
`runtime`):

| Driver | Runtime | What it is |
|---|---|---|
| `drivers/unkernel/` | `wasm` | a Linux kernel compiled to wasm, in a worker thread of this process; its network goes through its own Wisp server (`wisp.ts`), which applies each machine's policy. Memory forks and snapshots |
| `drivers/docker/` | `container` | a container on any Docker engine, or spread over several (`DOCKER_ENGINES`, comma-separated: a socket, `tcp://`, `ssh://`; new machines go to the least busy, forks and snapshot copies stay on their source's engine; a machine names its engine by the engine's Docker ID, so the list can be reordered or grown). Native speed; forks and snapshots are `docker commit` (files only); containers outlive the API and the next start adopts them (`adopt`, `sweep`) |

How the docker driver works, so a change keeps it working:
- It makes everything it needs on its engine on first use, named under its namespace (below):
  the machine images (`images/`, tagged by a hash of their files, so editing one rebuilds it), the egress gateway
  container and its two volumes. `prepare` does that at startup, so the first machine doesn't wait for a build.
- A machine has `NetworkMode: none`. A networked one mounts its own folder of the gateway's sockets volume
  (`Subpath`, Docker 26+); its init relays 127.0.0.1:3128 to that socket, and every proxy setting (env, apt,
  sudoers) points there. The gateway (`egress/egress.ts`, run by Node 24 as TypeScript) applies `drivers/policy.ts`
  per request and prints each refusal as a JSON line, which the driver follows. So only proxy-aware programs get out
  (`capabilities.egress: "proxy"`).
- Programs run through `docker exec`. A spawned command is supervised by a perl one-liner (its own session, so the
  runner's group signal reaches its children, and an exact exit code or signal). A port inside is reached through a
  perl relay over an exec, so it works on a remote engine where container addresses don't route.
- A namespace is one API's: a start sweeps the namespace's containers that no live machine row adopts. Unset, the
  namespace is the API's own, `loaner-<instance>`, where `<instance>` is an ID kept in `STATE_DIR/instance` from
  the first start (so two APIs on one engine never meet). The gateway carries that ID, and an API finding another's
  on a namespace it was told to use (`DOCKER_NAMESPACE`) refuses it, sweeping nothing: its boots answer why.
- The docker tests use their own namespaces (`loaner-test`, `-e2e`, `-adopt`…) and leave each one's gateway
  running, so the next run starts fast. To clear them: `docker rm -f $(docker ps -aq --filter name=loaner-)`
  and `docker volume rm` the matching `-sockets` and `-policies` volumes. A rebuilt image removes its older tags
  (one a container still runs from stays).

A new driver (a VM, say):
1. Make a folder `src/drivers/<name>/` with a `driver.ts` exporting a `Driver`. It enforces `BootSpec.network` its
   own way, calls `onDenied` for each refusal, and states its `capabilities` honestly.
2. Add `<name>.test.ts` with `describeDriver('<name>', makeDriver)` (`drivers/contract.ts`), and make it pass. Cases
   the capabilities rule out are skipped.
3. Add it to `drivers` in `app.ts`. The first one listed takes new machines; a snapshot boots only on its own
   runtime.

## Layout

| Path | What |
|---|---|
| `src/server.ts` | Node: env → `openDb` → `createApp` → listen |
| `src/guide.gen.ts` | `guide/` as a module (`pnpm guide`), served the same on both runtimes; a test fails when it is older than `guide/` |
| `src/app.ts` | the wiring only: auth and OAuth, every feature, the guide, MCP |
| `src/drivers/` | the compute seam: `index.ts` (types), `policy.ts`, `contract.ts` (the suite every driver passes), one folder per driver (`unkernel/`: the wasm kernel and its Wisp server; `docker/`: containers, their images and the egress gateway) |
| `Dockerfile` | the API's image, built from the repository root (`pnpm image` there builds and runs it) |
| `test/containers.test.ts`, `test/adopt.test.ts` | the API end to end on the container runtime, and a restart that adopts containers; both need a Docker engine and skip without one |
| `src/features/index.ts` | `FEATURES`, the one list of features, and the `Feature` shape |
| `src/features/<name>/` | one feature: `schema.ts` (tables + migration steps) · `repo.ts` (the only queries) · `routes.ts` (OpenAPI contracts) · `handlers.ts` (request → repo → HAL) · `tools.ts` (MCP tools) · `index.ts` (register, tools, sample tool arguments) · `<name>.test.ts` |
| `src/kit/` | the copied kit, owned by this app; `kit.json` records its version, and each part's `README.md` says what it is for and its rules (start with `core`, `db`, `mcp`, `testing`). A newer kit: `npx @escalay/kit upgrading` prints what changed for these parts since `kit.json`'s version and what to do; then `diff --patch`, then `update`, then the `doctor --keep <files>` it ends with for the edits you keep. The CLI's engine in `packages/sdk`: `npx @escalay/kit cli --sdk ../../packages/sdk --update` |
| `guide/` | the agent guide: templates whose `{{api.endpoints}}` and `{{mcp.tools}}` are generated from the code |
| `brand/` | the brand: `brand.ts` (name, title, a description of at most 100 characters, the accent) and `icon.svg` (add `icon-dark.svg` for dark backgrounds); MCP, the Server Card, the docs, the A2A card, the guide's `{{brand.*}}` and the favicon all read it |
| `src/brand.gen.ts` | `brand/` rendered (`npx @escalay/kit brand`): the favicon, PNG icons and OG card as base64, committed so nothing renders at runtime; the SVG alone until the first render. `npx @escalay/kit doctor` says when it is stale |
| `guide/skills/loaner/` | the skill this product ships to the agents that use it: `SKILL.md` routes, `references/<job>.md` is one playbook per job. Served at `/skills/*`, offered over MCP as skills and prompts, and installed with `npx skills add <this deployment's address> -y` or from the repository |
| `.agents/skills/` | skills for developing this repository (`.claude/skills` links here). Never served, and marked `metadata.internal: true` so installing from the repository does not offer them |
| `skills.sh.json` | tells `npx skills add <this repository> -y` that the product's skill is in `guide/skills/` |
| `src/examples.ts`, `src/examples.gen.json` | the examples `/openapi.json` shows: request bodies written to work as they are, answers captured from a real run. `test/examples.test.ts` sends every operation as the docs show it (2xx, an answer that fits its schema) and checks every example against its schema. A route added or changed: write its request example, then `pnpm examples` recaptures the answers (a plain test run checks them and writes nothing) |
| `test/api.test.ts` | every route linted, every MCP tool run (`toolsRun`), every guide placeholder filled and every route the guide names real (`guideRoutes`) |
| `container/entrypoint.sh` | the env allowlist: the API sees only the variables it reads (`test/env.test.ts` keeps it equal to `Env`) |

## Rules

- Only a feature's `repo.ts` queries the database; handlers call the repo. That keeps a move off SQLite to one file
  per feature (`openDb` takes any Drizzle SQLite database: Turso via `drizzle-orm/libsql`, D1 via `drizzle(env.DB)`).
- A migration step never changes once it has run anywhere; a change is a new step at the end of the list.
- A new env var the API reads goes into `Env` in `src/app.ts` and `container/entrypoint.sh` (`${NAME:+NAME="$NAME"}`): `test/env.test.ts` and `kit doctor` fail until both have it. Locally it goes in `.env` (`.env.example` lists it).
- `src/kit/` and generated files are left out of `pnpm lint` and `pnpm format`: the kit's copy must stay as the kit wrote it for `doctor` and `update`. What `init` and `feature` write is in the kit's long-line style, so run `pnpm format` after either.
- The starter's text is the product's to replace: the product skill's description, `brand/brand.ts`'s description, and each feature's in `src/features/catalog.ts`. `npx @escalay/kit doctor` fails while any is left.
- A product skill holds no `{{placeholder}}`: the copy in the repository is the copy people install. Run `pnpm guide` after editing one. The kit's `api-kit-skills` skill (`npx skills add escalay/api-kit -y`) is how to write them: from a test of what agents get wrong, never from the route list.
