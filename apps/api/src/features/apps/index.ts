/**
 * Apps: unkernel's own app recipes that need no screen (git, node, python, postgres, nginx, docker…), installed on a
 * machine the way its desktop installs them. The install runs as a command, so a slow one is followed like any other
 * (202, get_command with wait 25). The recipes come from `catalog.gen.ts` (`pnpm recipes`).
 */
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi'
import { HAL_JSON, LinksSchema, linksOf, originOf, problemResponses, ProblemError } from '../../kit/index.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { applyWait, retryAfter, waitSeconds } from '../../kit/streams/index.js'
import type { Feature } from '../index.js'
import { CommandSchema, PATH as COMMANDS } from '../commands/routes.js'
import { commandSummary } from '../commands/tools.js'
import { id as machineParam, PATH as MACHINES } from '../machines/routes.js'
import { machineId } from '../machines/tools.js'
import { CATALOG, type Recipe } from './catalog.gen.js'

const TAG = 'Apps'
const PATH = '/api/v1/apps'
const SUDO_SH = 'if [ "$(id -u)" != 0 ] && command -v sudo >/dev/null 2>&1; then SUDO=sudo; else SUDO=; fi'
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
/** Writes stdin to $1 (relative to ~, or absolute) with mode $2, as root when the user can't write there. */
const WRITE_SH = `set -e; cd ~; case "$1" in */*) d=\${1%/*};; *) d=.;; esac; S=
if ! { mkdir -p "$d" 2>/dev/null && [ -w "$d" ] && { [ ! -e "$1" ] || [ -w "$1" ]; }; }; then ${SUDO_SH}; S=\${SUDO:+$SUDO -n}; fi
$S mkdir -p "$d"; $S tee "$1" >/dev/null; $S chmod "$2" "$1"`

const byId = new Map<string, Recipe>(CATALOG.map((recipe) => [recipe.id, recipe]))

/** Puts a program from `$1` (a URL with ARCH for amd64/arm64) at ~/.local/bin/$2, which is on every shell's path. */
const RELEASE_SH = (url: string, name: string) =>
  `case "$(uname -m)" in x86_64) ARCH=amd64;; aarch64|arm64) ARCH=arm64;; *) echo "no ${name} for $(uname -m)" >&2; exit 1;; esac
mkdir -p ~/.local/bin && curl -fsSL -o ~/.local/bin/${name} "${url}" && chmod 755 ~/.local/bin/${name} && ~/.local/bin/${name} --version`

/**
 * What changes on a container machine, whose image is a plain distro rather than unkernel's: two recipes need what a
 * container lacks, and the ones unkernel's image fetches on a program's first call (it has a shim for each) get a
 * real install instead.
 */
const ON_CONTAINERS: Record<
  string,
  { unsupported: string } | { packages: { debian: string[]; alpine: string[] } } | { script: string }
> = {
  docker: {
    unsupported:
      'Docker inside a machine needs its own daemon, which a container machine can’t run. Use a wasm machine (runtime "wasm"), or run the containers you need as machines of their own.',
  },
  sshfs: {
    unsupported:
      'sshfs mounts through FUSE, which a container machine has no access to. Use a wasm machine (runtime "wasm").',
  },
  node: { packages: { debian: ['nodejs', 'npm'], alpine: ['nodejs', 'npm'] } },
  bun: {
    script: `command -v unzip >/dev/null || { if command -v apt-get >/dev/null; then apt update -q && apt install -y -q unzip; else $SUDO apk add unzip; fi; }
curl -fsSL https://bun.sh/install | bash && mkdir -p ~/.local/bin && ln -sf ~/.bun/bin/bun ~/.local/bin/bun && bun --version`,
  },
  claude: {
    script: `if command -v apk >/dev/null; then $SUDO apk add libgcc libstdc++ ripgrep; fi
curl -fsSL https://claude.ai/install.sh | bash && ~/.local/bin/claude --version`,
  },
  fx: { script: RELEASE_SH('https://github.com/antonmedv/fx/releases/latest/download/fx_linux_$ARCH', 'fx') },
}

const onContainers = (recipe: Recipe) => ON_CONTAINERS[recipe.id]
/** Why a recipe can't run on this runtime, or nothing when it can. */
const unsupportedOn = (recipe: Recipe, runtime: string) => {
  const change = runtime === 'container' ? onContainers(recipe) : undefined
  return change && 'unsupported' in change ? change.unsupported : undefined
}
const packagesFor = (recipe: Recipe, distro: string) =>
  (recipe.packages as Record<string, readonly string[] | null>)[distro] ?? null
/** Runs on any distro when it names none; else only on those it lists (an empty list: nothing to install there). */
const runsOn = (recipe: Recipe, distro: string) =>
  (!recipe.packages.debian && !recipe.packages.alpine) || packagesFor(recipe, distro) !== null
const home = (path: string) => path.replace(/^~\//, '')
const filePath = (recipe: Recipe, name: string) =>
  name.startsWith('/') || name.startsWith('~/') ? name : `${recipe.dir}/${name}`
const shown = (command: string) => command.replaceAll('$SUDO ', 'sudo ')

/** The install as one command line: the packages (apt with an update and a retry, or apk), or the shim's first call. */
const installScript = (recipe: Recipe, distro: string, runtime: string) => {
  const change = runtime === 'container' ? onContainers(recipe) : undefined
  if (change && 'script' in change)
    return `set -e\n${SUDO_SH}\napt() { $SUDO env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 "$@" </dev/null; }\n${change.script}\necho "ready: ${recipe.title} (files in ${recipe.dir}; its own steps are in run.sh)"`
  const pkgs =
    change && 'packages' in change
      ? change.packages[distro as 'debian' | 'alpine']
      : (packagesFor(recipe, distro) ?? [])
  const list = pkgs.map(q).join(' ')
  const debian = `apt() { $SUDO env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 "$@" </dev/null; }
if [ "$(dpkg-query -W -f='\${db:Status-Status}\\n' ${list} 2>/dev/null | grep -cx installed)" = ${pkgs.length} ]; then echo "already installed: ${pkgs.join(' ')}"
else apt install -y -q ${list} || { apt update -q && apt install -y -q ${list}; }; fi`
  // unkernel's Alpine turns its community repository on with this; a plain Alpine image has it on already
  const alpine = `${recipe.community ? '[ ! -x /etc/kw-apk-enable ] || $SUDO /etc/kw-apk-enable\n' : ''}$SUDO apk add ${list}`
  // No packages: the image installs it on its first call (node, bun, docker, claude, fx), so call it once
  const install = !pkgs.length
    ? `${recipe.id} --version </dev/null || ${recipe.id} version </dev/null || true`
    : distro === 'alpine'
      ? alpine
      : debian
  return `set -e\n${SUDO_SH}\n${install}\necho "ready: ${recipe.title} (files in ${recipe.dir}; its own steps are in run.sh)"`
}

const RecipeSchema = z
  .object({
    id: z.string().openapi({ example: 'postgres' }),
    group: z.string(),
    title: z.string(),
    description: z.string(),
    dir: z.string().openapi({ description: 'Where its files go on the machine.' }),
    packages: z
      .object({ debian: z.array(z.string()).nullable(), alpine: z.array(z.string()).nullable() })
      .openapi({ description: 'What it installs per distro; null: it does not run there.' }),
    files: z.array(z.string()).openapi({ description: 'The files it writes into `dir`.' }),
    run: z
      .array(z.string())
      .openapi({ description: 'Its own steps (run.sh), as the desktop runs them; some open an interactive program.' }),
    ports: z.array(z.number().int()).openapi({ description: 'Ports it serves HTTP on once running.' }),
    runtimes: z.array(z.string()).openapi({
      description: 'The runtimes on this server it installs on (install_app on another is a 409 saying why).',
    }),
    _links: LinksSchema,
  })
  .openapi('App', { description: 'An app recipe from unkernel: what it installs, writes and runs.' })

const cardOf = (origin: string, recipe: Recipe, runtimes: string[]) => ({
  id: recipe.id,
  group: recipe.group,
  title: recipe.title,
  description: recipe.description,
  dir: recipe.dir,
  packages: {
    debian: recipe.packages.debian ? [...recipe.packages.debian] : null,
    alpine: recipe.packages.alpine ? [...recipe.packages.alpine] : null,
  },
  files: Object.keys(recipe.files),
  run: recipe.commands.map(shown),
  ports: [...recipe.ports],
  runtimes: runtimes.filter((runtime) => !unsupportedOn(recipe, runtime)),
  notOn: runtimes.filter((runtime) => unsupportedOn(recipe, runtime)),
  _links: linksOf(origin, { self: `${PATH}/${recipe.id}`, list: PATH }),
})

const routes = {
  list: createRoute({
    method: 'get',
    path: PATH,
    operationId: 'listApps',
    tags: [TAG],
    summary: 'Apps you can install',
    description:
      'Tools, runtimes and servers a machine can install in one call (unkernel’s own recipes, the ones that need no screen).',
    responses: {
      200: {
        content: {
          [HAL_JSON]: {
            schema: z
              .object({
                count: z.number().int(),
                _embedded: z.object({ apps: z.array(RecipeSchema) }),
                _links: LinksSchema,
              })
              .openapi('AppList', { description: 'Every app recipe.' }),
          },
        },
        description: 'Every app.',
      },
      ...problemResponses(401),
    },
  }),
  get: createRoute({
    method: 'get',
    path: `${PATH}/{app}`,
    operationId: 'getApp',
    tags: [TAG],
    summary: 'One app',
    description: 'What an app installs, the files it writes and the steps it runs.',
    request: {
      params: z.object({
        app: z.string().openapi({ description: 'The app’s id, from list_apps.', example: 'postgres' }),
      }),
    },
    responses: {
      200: { content: { [HAL_JSON]: { schema: RecipeSchema } }, description: 'The app.' },
      ...problemResponses(401, 404),
    },
  }),
  install: createRoute({
    method: 'post',
    path: `${MACHINES}/{id}/apps/{app}`,
    operationId: 'installApp',
    tags: [TAG],
    summary: 'Install an app',
    description:
      'Writes the app’s files (and a run.sh with its steps) into its folder, then installs its packages as a command: 201 when done within `wait`, else 202 with `Location` to follow, like any command. Installing again is safe: what is there is kept.',
    request: {
      params: z.object({
        id: machineParam,
        app: z.string().openapi({ description: 'The app’s id, from list_apps.', example: 'python' }),
      }),
      body: {
        required: false,
        content: {
          'application/json': {
            schema: z
              .object({
                wait: z
                  .number()
                  .int()
                  .min(0)
                  .max(25)
                  .optional()
                  .openapi({ description: 'Seconds to wait for the install (default 20).' }),
              })
              .openapi('AppInstall', { description: 'How long to wait.' }),
          },
        },
      },
    },
    responses: {
      201: { content: { [HAL_JSON]: { schema: CommandSchema } }, description: 'Installed.' },
      202: { content: { [HAL_JSON]: { schema: CommandSchema } }, description: 'Still installing: follow `Location`.' },
      ...problemResponses(400, 401, 404, 409, 410),
    },
  }),
}

type Card = ReturnType<typeof cardOf>
const tools: McpTool[] = [
  mcpTool({
    name: 'list_apps',
    title: 'Apps you can install',
    description:
      'Tools, runtimes and servers install_app puts on a machine in one call: git, go, rust, node, python, bun, postgres, sqlite, valkey, nginx, docker and more.',
    input: z.object({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'app list', examples: [{ run: 'app list', about: 'What can be installed' }] },
    call: () => ({ path: PATH }),
    summarize: (page: { _embedded: { apps: Card[] } }) =>
      page._embedded.apps
        .map(
          (a) =>
            `${a.id} (${a.group}) · ${a.description}${a.ports.length ? ` · serves :${a.ports.join(', :')}` : ''}${a.notOn.length ? ` · not on ${a.notOn.join(', ')} machines` : ''}`,
        )
        .join('\n'),
  }),
  mcpTool({
    name: 'install_app',
    title: 'Install an app',
    description:
      'Installs one of list_apps on a machine (packages and its files), the way unkernel’s desktop does. Slow installs keep going in the background: follow them with get_command. Faster than working out the packages yourself for these.',
    input: z.object({
      machine: machineId,
      app: z.string().describe('The app’s id from list_apps, e.g. "postgres".'),
      wait: z.number().int().min(0).max(25).optional().describe('Seconds to wait (default 20).'),
    }),
    annotations: { openWorldHint: true },
    cli: { name: 'app install', examples: [{ run: 'app install <machine> --app python', about: 'Install Python 3' }] },
    call: ({ machine, app, wait }) => ({
      method: 'POST',
      path: `${MACHINES}/${encodeURIComponent(machine)}/apps/${encodeURIComponent(app)}`,
      body: wait === undefined ? {} : { wait },
    }),
    summarize: commandSummary,
  }),
]

export const feature: Feature = {
  name: 'apps',
  tag: { name: TAG, description: 'Install tools, runtimes and servers in one call, from unkernel’s own recipes.' },
  migrations: [],
  register: async (app, { parts }) => {
    const recipeOf = (id: string) => {
      const recipe = byId.get(id)
      if (!recipe)
        throw new ProblemError('not_found', {
          detail: `No app "${id}". GET ${PATH} lists them: ${[...byId.keys()].join(', ')}.`,
        })
      return recipe
    }

    const list: RouteHandler<typeof routes.list> = async (c) => {
      const origin = originOf(c)
      return c.json(
        {
          count: CATALOG.length,
          _embedded: { apps: CATALOG.map((recipe) => cardOf(origin, recipe, parts.machines.runtimes())) },
          _links: linksOf(origin, { self: PATH }),
        },
        200,
      )
    }
    const get: RouteHandler<typeof routes.get> = async (c) =>
      c.json(cardOf(originOf(c), recipeOf(c.req.valid('param').app), parts.machines.runtimes()), 200)

    const install: RouteHandler<typeof routes.install> = async (c) => {
      const { id, app: appId } = c.req.valid('param')
      const recipe = recipeOf(appId)
      const machine = await parts.machines.row(id)
      const guest = await parts.machines.guestOf(id)
      const unsupported = unsupportedOn(recipe, machine!.runtime)
      if (unsupported) throw new ProblemError('conflict', { detail: unsupported })
      if (!runsOn(recipe, machine!.distro))
        throw new ProblemError('conflict', {
          detail: `${recipe.title} runs on ${Object.entries(recipe.packages)
            .filter(([, p]) => p)
            .map(([d]) => d)
            .join(' or ')}, and ${id} runs ${machine!.distro}. Make a machine with that distro.`,
        })
      const files: Array<[string, { content: string; mode: number }]> = [
        ...Object.entries(recipe.files).map(
          ([name, f]) => [filePath(recipe, name), f] as [string, { content: string; mode: number }],
        ),
        [
          `${recipe.dir}/run.sh`,
          {
            content: `#!/bin/sh\n# ${recipe.title}: its own steps, as unkernel's desktop runs them\nset -e\n${SUDO_SH}\ncd "$(dirname "$0")"\n${recipe.commands.join('\n')}\n`,
            mode: 0o755,
          },
        ],
      ]
      for (const [path, f] of files) {
        const r = await guest.exec('/bin/sh', ['-c', WRITE_SH, 'sh', home(path), f.mode.toString(8)], {
          input: f.content,
        })
        if (r.exitCode !== 0)
          throw new ProblemError('bad_request', { detail: `Writing ${path} failed: ${(r.stderr || r.stdout).trim()}` })
      }
      const seconds = waitSeconds(c, (c.req.valid('json') ?? {}).wait, 20)
      const row = await parts.commands.start(id, {
        cmd: installScript(recipe, machine!.distro, machine!.runtime),
        cwd: recipe.dir.startsWith('~/') ? undefined : recipe.dir,
        timeoutSeconds: 1800,
      })
      await parts.commands.waitEnd(row.id, seconds)
      applyWait(c, seconds)
      // The command's own card, so following it is the same as following any command
      // …asked as the caller, so it passes the same auth and sees the same machines
      const authorization = c.req.header('authorization')
      const card = await (
        await app.request(`${COMMANDS}/${row.id}`, {
          headers: { accept: HAL_JSON, ...(authorization ? { authorization } : {}) },
        })
      ).json()
      const running = card.state === 'running'
      if (running) retryAfter(c, 5)
      return c.json(card, running ? 202 : 201, { location: `${COMMANDS}/${row.id}` })
    }

    app.openapi(routes.list, list)
    app.openapi(routes.get, get)
    app.openapi(routes.install, install)
  },
  tools,
  samples: async (request) => {
    const { id: machine } = (await (
      await request('/api/v1/machines', {
        method: 'POST',
        body: JSON.stringify({ name: 'apps sample', memoryMiB: 256 }),
      })
    ).json()) as { id: string }
    // sqlite: a small apt install, quick enough for the tool test
    return { list_apps: {}, install_app: { machine, app: 'sqlite', wait: 25 } }
  },
}
