# Deployments (plan)

The plan for deploying a web app into a Loaner machine in one step, the way `wrangler deploy` or `netlify deploy`
puts an app online: a Next.js, Astro, Hono, Vite or plain Node app from a folder, a git repository or files an agent
already wrote, built, started, kept running and reachable at a stable name. Decided on 2026-11-30; nothing here is
built yet.

## Why

An agent asked to "run a nice web app in React and serve it" (2026-11-30, through Yardhand) got there, slowly and by
knowing the recipe:

| Step | What it cost | Why |
|---|---|---|
| Install Node | 163 s | the default machine has no Node; `install_app node` installs it from Debian each time |
| Write the app | 6 `write_file` calls | no way to send a folder in one call over MCP |
| `npm install` | 15 s, on every new machine | nothing cached |
| Serve it | 3 calls: a command with `timeoutSeconds: 0`, `wait_for_port`, `share_port` | the agent has to know the steps |
| Vite settings | `host: 0.0.0.0` and `allowedHosts: true` by hand | otherwise Vite refuses the share's host, silently |
| Afterwards | a random URL, a stop after 2 idle hours, and the server gone after any Loaner redeploy | a server is a command, not a service |

## Decisions

- **Two kinds of deployment.** `app` is supervised: its start command restarts when it exits and after a Loaner
  restart or update, and its machine is kept while the deployment exists. `preview` is today's model made one call:
  it stops when idle past its `ttlMinutes`.
- **Stable names.** A deployment named `focus` answers at `focus` in the shared-port host template
  (`focus-loaner.escalay.space` on the maintainers' server), and keeps it across redeploys.
- **Three sources.** A folder sent as a tarball (the CLI and SDK respect `.gitignore`), a git URL with a ref (and a
  token for a private repository), or a folder already on a machine (`{machine, path}`), for an agent that wrote it.
- **The CLI and the MCP tools ship together**, both thin over one route.

## How it works

1. **Runtime templates come with Loaner:** `node` (Node 24 with npm, pnpm and bun, through corepack), then `bun` and
   `python`. Each is built on first use, and warm machines can be kept per template, so a deployment starts on a
   ready machine in a fraction of a second instead of 163 s.
2. **`POST /api/v1/deployments`** with `{name, kind, source, env, build?, start?, port?, template?}` answers `202`;
   `GET /api/v1/deployments/{name}?wait=25` follows it to `ready` (with its `url` and machine) or `failed` (with the
   failing step and its output). A folder goes up with `PUT /api/v1/deployments/{name}/archive` (a `.tar.gz`).
3. **What to run, found from the code**, unless `loaner.json` in the folder says otherwise:

   | Found | Build | Start |
   |---|---|---|
   | `next` | `next build` | `next start -H 0.0.0.0 -p $PORT` |
   | `astro`, server output | `astro build` | `node dist/server/entry.mjs` with `HOST=0.0.0.0` and `PORT` |
   | `astro` static, Vite, or a `dist/` only | the `build` script | the built folder served by a small static server in the template, so no dev server's host check applies |
   | `hono` or any `start` script | the `build` script, if any | `npm start` (or the lockfile's manager) with `PORT` and `HOST=0.0.0.0` |

   The package manager follows the lockfile (`pnpm-lock.yaml`, `bun.lock`, `package-lock.json`, `yarn.lock`).
4. **Services.** A machine gains `services`: a name, a command, a folder, a port and an environment. The runner keeps
   each one running (restarting it with a growing pause when it exits), starts them again when a machine is adopted
   after a Loaner restart, and their logs read like a command's. A machine with a service isn't stopped for being
   idle. Deployments of kind `app` are a machine with one service; anyone can use services directly.
5. **Names.** Shares gain an optional `name` (lowercase letters, digits and dashes, 3 to 40 long, some reserved,
   one owner each: the key that made it, or the admin key). The host is the shared-port template with the name in
   place of the slug. A redeploy builds on a new machine and moves the name only when the new one answers on its
   port, then retires the old machine, so a failed build leaves the old version serving.
6. **Environment.** A deployment's `env` is kept with it and handed to its build and start; the API shows the names,
   never the values.

## Interfaces

- **CLI:** `npx loaner-sdk deploy [folder] --name focus [--preview] [--env-file .env]`, then `list`, `logs <name>`,
  `open <name>` and `delete <name>`. It reads `LOANER_URL` and `LOANER_KEY`.
- **MCP:** `deploy_app` (folder on a machine, git URL, or an archive uploaded first), `list_deployments`,
  `get_deployment`, `deployment_logs`, `delete_deployment`; the skill gains a `deploy-an-app` playbook.
- **SDK:** `loaner.deployments.create/get/list/delete` and `deploy(folder, options)`.

## Steps

| Step | What | Size |
|---|---|---|
| 1 | Runtime templates (`node` first) and warm machines per template | half a day |
| 2 | The deployment route: sources, detection, install, build, start, share, as `preview` | a day |
| 3 | Services, and deployments of kind `app` | a day |
| 4 | Names, redeploys that move a name, and the maintainers' forward and router rules widened | half a day |
| 5 | CLI, MCP tools, playbook, examples for Next.js, Hono and Astro (Hono in the gate, the others with `SLOW_EXAMPLES=1`) | half a day to a day |

Each step is its own pull request and leaves Loaner working.

## Taken as given

- A deployment builds on its own machine; there is no separate build machine.
- Node apps first; Python follows the same shape.
- On the maintainers' server, names need the forward on contabo-1 and the router on contabo-2 to accept
  `<name>-loaner.escalay.space`, not only 24-character slugs.
