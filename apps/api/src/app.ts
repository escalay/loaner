/**
 * Loaner: the kit's agent-ready API with this app's features on it. Each feature in `features/` brings its routes,
 * tables and MCP tools; this file only wires them: auth and OAuth, every feature, the agent guide, MCP.
 *
 * The same on every runtime: `server.ts` (Node) and `worker.ts` (Cloudflare Workers) each open the database and call it.
 *
 * @example
 * const app = await createApp({ db: await openDb('file:.state/state.sqlite'), env: process.env, address: 'socket' })
 */
import { TELEMETRY_TAG, telemetryTools } from './kit/telemetry/index.js'
import { callerOf } from './features/access/access.js'
import { telemetryEnv, usageReport } from './features/usage/index.js'
import { createUpdates, type Updates } from './features/updates/updates.js'
import { EXAMPLES } from './examples.js'
import BRAND from '../brand/brand.js'
import { BRAND_ASSETS } from './brand.gen.js'
import { CATALOG } from './features/catalog.js'
import { flagsOf } from './features/flags.js'
import { FEATURES } from './features/index.js'
import { GUIDE_FILES } from './guide.gen.js'
import {
  accessOwner,
  createAgentApi,
  createBrand,
  createOAuth,
  dbGuardStore,
  dbOAuthStore,
  featureTools,
  KEYS_TAG,
  keyTools,
  hashApiKey,
  parseApiKeys,
  registerKeys,
  storedKeysOf,
  problemResponse,
  serveGuide,
  type AddressTrust,
  type Db,
} from './kit/index.js'
import { guideSkills, inProcess, mcpServerFactory, mountMcp } from './kit/mcp/index.js'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { APPROVE_PATH, askForAdminKey, registerSignIn } from './features/access/sign-in.js'
import { UPLOADS } from './features/deployments/index.js'
import { portHosts, sharedPortServer, tlsAsk } from './features/ports/share.js'
import { createRunner, type Runner } from './features/commands/runner.js'
import { commandsRepo } from './features/commands/repo.js'
import type { Driver, Runtime } from './drivers/index.js'
import { dockerDriver, enginesFrom } from './drivers/docker/driver.js'
import { unkernelDriver } from './drivers/unkernel/driver.js'
import { createPool, DEFAULT_LIMITS, type MachinePool } from './features/machines/pool.js'
import { templatesRepo } from './features/templates/repo.js'
import { machinesRepo } from './features/machines/repo.js'
import { createEvents, type Events } from './kit/events/index.js'
import { createAccess, type Access } from './features/access/access.js'
import { createNetwork } from './features/network/network.js'
import { machineByName as byName } from './features/machines/named.js'
import { createWebhooks, timerJobs, type DeliveryJob, type Webhooks } from './kit/webhooks/index.js'
import { createArtifacts, type Artifacts } from './features/artifacts/store.js'
import { artifactServer, FONTS, LIBRARIES, ownFile } from './features/artifacts/serve.js'
import { createPeople, type People } from './features/artifacts/people.js'
import { UPLOADS_PATH as ARTIFACT_UPLOADS } from './features/artifacts/routes.js'
import { machineBrowser, type Browse } from './features/artifacts/look/browser.js'
import { createLook, type Look } from './features/artifacts/look/look.js'
import { LOOKS_PATH } from './features/artifacts/routes.js'
import { createLocks, lockGate, type Locks } from './features/urls/locks.js'
import { createDataEndpoint } from './features/data/endpoint.js'
import { rulesRepo, type RulesRepo } from './features/data/schema.js'
import { createDataStore, type DataStore } from './features/data/store.js'
import { appDataServer } from './features/data/app.js'
import { snapshotStore, type SnapshotStore } from './features/snapshots/store.js'
// kit:imports (a part's imports, `kit add <part> --wire`; each marker below is where it writes)

export type Env = {
  API_KEYS?: string
  OAUTH_SIGNING_KEY?: string
  ACCESS_TEAM?: string
  ACCESS_AUD?: string
  PUBLIC_HOST?: string
  /** The header a trusted proxy puts the caller's address in (`cf-connecting-ip`); unset, the connection's own. */
  ADDRESS_HEADER?: string
  /** `off` stops the daily anonymous usage report (docs/telemetry.md); DO_NOT_TRACK=1 does too. */
  LOANER_TELEMETRY?: string
  DO_NOT_TRACK?: string
  /** How it was installed, for the usage report: compose, coolify, docker or source. */
  LOANER_INSTALL?: string
  /** The daily check for a newer version (`off` stops it). */
  LOANER_UPDATE_CHECK?: string
  /** `on`: install a newer version by itself, through the updater. */
  LOANER_AUTO_UPDATE?: string
  /** Where the newest version is asked (default Pulse's `/v1/loaner/latest`). */
  LOANER_UPDATE_URL?: string
  /** A platform's deploy hook, called for an update where no updater runs (Coolify's restart URL). */
  LOANER_UPDATE_HOOK?: string
  LOANER_UPDATE_HOOK_TOKEN?: string
  FEATURES_OFF?: string
  /** Where command logs and snapshots are kept (default .state, beside the database). */
  STATE_DIR?: string
  /** Machines running at once (default 8). */
  MAX_MACHINES?: string
  /** Default machines kept booted ahead, so a plain create answers at once (default 0). They count in MAX_MACHINES. */
  WARM_MACHINES?: string
  /** Loaner's own templates to build and keep, comma-separated (`node`; none by default, `node` in the release's compose file). */
  TEMPLATES_BUILTIN?: string
  /** Machines kept booted ahead from container templates, `name:count` comma-separated (`node:3`). They count in MAX_MACHINES. */
  WARM_TEMPLATES?: string
  /** Guest memory a machine gets unless it asks, in MiB (default 1024). */
  MACHINE_MEMORY_MIB?: string
  /** Memory a deployment's machine gets unless the deploy asks, in MiB (default 2048, at most the largest machine): builds need more. */
  DEPLOY_MEMORY_MIB?: string
  /** What a machine may write to its disk unless it asks, in MiB, where its runtime tracks it (default 10240). */
  MACHINE_DISK_MIB?: string
  /** `keys` asks every caller for an API key; `open` (the default here, a local box; the image says keys) lets anyone in. */
  AUTH?: string
  /**
   * The box's own key, kept as a secret (in a secrets manager): it sees everything, makes keys for apps
   * (`POST /api/keys`), and approves agents' OAuth sign-ins. Hashed at start, like API_KEYS' entries.
   */
  ADMIN_KEY?: string
  /** What runs machines, the default first: `unkernel` (wasm, in this process) and/or `docker` (default unkernel). */
  DRIVERS?: string
  /**
   * The Docker engines for the docker driver, comma-separated in a fixed order: `unix:///var/run/docker.sock`,
   * `tcp://engine:2375`, `ssh://user@box`. New machines go to the least busy. Default: the one Docker's own
   * `DOCKER_HOST` names, or this box's.
   */
  DOCKER_ENGINES?: string
  /** Prefixes everything the docker driver makes on its engine (default loaner): one API per namespace. */
  DOCKER_NAMESPACE?: string
  /** A container runtime for docker machines, such as `runsc` (gVisor). */
  DOCKER_RUNTIME?: string
  /**
   * Where shared ports live: `<slug>.<PORTS_DOMAIN>` (its DNS and certificate need `*.<PORTS_DOMAIN>`). Unset: the
   * API's own host, which on localhost needs nothing.
   */
  PORTS_DOMAIN?: string
  /**
   * Where shared ports live when they can't sit under one domain: a host with `{slug}` in it, such as
   * `{slug}-ports.example.com` (its DNS and certificate need `*-ports.example.com`). Wins over PORTS_DOMAIN.
   */
  PORTS_HOST?: string
  /** How many versions of each artifact are kept (default 50). */
  ARTIFACT_VERSIONS?: string
  /** The most one artifact's or app's database may hold, in MiB (default 100). */
  DATA_MAX_MIB?: string
  /**
   * Where a deployed app's server reaches this API for its data, when that isn't `https://<PUBLIC_HOST>`: a local run, or
   * a box whose public name its own machines can't reach.
   */
  DATA_ORIGIN?: string
}

/** This API's own ID, kept in its state folder from its first start: what it claims a docker namespace with. */
export const instanceOf = (stateDir: string) => {
  const file = join(stateDir, 'instance')
  if (existsSync(file)) return readFileSync(file, 'utf8').trim()
  mkdirSync(stateDir, { recursive: true })
  const instance = randomBytes(4).toString('hex')
  writeFileSync(file, `${instance}\n`)
  return instance
}

/**
 * The drivers DRIVERS names, in its order: the first takes machines that don't ask for a runtime. The docker
 * driver's namespace is DOCKER_NAMESPACE, or this API's own (`loaner-<instance>`).
 */
export const driversFrom = (env: Env, instance?: string): Driver[] =>
  (env.DRIVERS ?? 'unkernel')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => {
      if (name === 'unkernel') return unkernelDriver({ templatesDir: join(env.STATE_DIR ?? '.state', 'templates') })
      if (name === 'docker')
        return dockerDriver({
          engines: enginesFrom(env.DOCKER_ENGINES),
          namespace: env.DOCKER_NAMESPACE ?? (instance ? `loaner-${instance}` : undefined),
          instance,
          runtime: env.DOCKER_RUNTIME,
        })
      throw new Error(`DRIVERS names "${name}": the drivers are unkernel and docker`)
    })

/** The kit parts a feature calls, made here and handed to each (sharing's `forget` when a space goes): `{ sharing?: Sharing }` once added. */
export type Parts = {
  access: Access
  events: Events
  webhooks: Webhooks
  machines: MachinePool
  commands: Runner
  snapshots: SnapshotStore
  updates: Updates
  artifacts: Artifacts
  people: People
  data: DataStore
  dataRules: RulesRepo
  locks: Locks
  look: Look
}

// kit:module
export const VERSION = '0.10.0' // x-release-please-version
// A switchable feature's tools name their switch, so a 403 from one names a switch an agent can find
export const TOOLS = [
  ...FEATURES.flatMap((feature) =>
    feature.switch ? featureTools(feature.tools, CATALOG, feature.switch) : feature.tools,
  ),
  // who_am_i, and making and revoking keys (the keys part), for handing an agent a key of its own
  ...keyTools(),
  ...telemetryTools(),
]

/** WARM_TEMPLATES (`node:3,python:1`) as counts by template name; an entry without a count is one. */
const warmTemplatesOf = (setting = '') =>
  Object.fromEntries(
    setting
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const [name, count] = entry.split(':')
        return [name!.trim(), Math.max(0, Number(count ?? 1) || 0)]
      }),
  )

/** `address`: where an anonymous caller's address comes from, which only the runtime knows (server.ts, worker.ts). */
export const createApp = async ({
  db,
  env,
  address,
  drivers,
  browse,
}: {
  db: Db
  env: Env
  address?: AddressTrust
  /** What runs machines, one per runtime; the first takes new machines (default: unkernel, wasm). */
  drivers?: readonly Driver[]
  /** What opens an artifact to look at it (default: a browser on a machine); tests bring one of their own. */
  browse?: Browse
}) => {
  const open = env.AUTH !== 'keys'
  const adminHash = env.ADMIN_KEY ? hashApiKey(env.ADMIN_KEY) : undefined
  const apiKeys = parseApiKeys(env.API_KEYS)
  if (adminHash) apiKeys.set(adminHash, 'admin')
  const fixedKeys = [...apiKeys.values()]
  if (!open && !fixedKeys.length)
    console.error(
      'loaner: AUTH=keys and no key to start with: set ADMIN_KEY (any long random secret) to use this server, or AUTH=open on a private network',
    )
  const access = env.ACCESS_TEAM && env.ACCESS_AUD ? { team: env.ACCESS_TEAM, audience: env.ACCESS_AUD } : undefined
  // Who may approve a sign-in on the kit's pages: the person Access proved. With the people part (`kit add people`),
  // ask its session too, or a deploy signed in by passkey alone can never approve (its README's owner asks Access too):
  // async (c) => { const person = await personOf(c, db); return person?.role === 'owner' ? person.email : null }
  const owner = access ? accessOwner(access) : async () => null
  // kit:setup
  // A refresh sent twice within 30 seconds (two tabs, a retry) gets the same successor instead of ending the sign-in
  const oauth = env.OAUTH_SIGNING_KEY
    ? createOAuth({
        name: 'Loaner',
        signingKey: env.OAUTH_SIGNING_KEY,
        store: await dbOAuthStore(db),
        owner,
        reuseGraceSeconds: 30,
        // A real host only: on localhost the origin is the request's own (http, with its port)
        ...(env.PUBLIC_HOST && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(env.PUBLIC_HOST)
          ? { publicOrigin: `https://${env.PUBLIC_HOST}` }
          : {}),
        limits: { store: await dbGuardStore(db), ...(address ? { address } : {}) },
        // No single sign-on on a self-hosted box: the admin key approves, on the app's own page
        approve: askForAdminKey,
      })
    : undefined
  const app = createAgentApi({
    title: 'Loaner',
    examples: EXAMPLES,
    version: VERSION,
    description: [
      'Linux machines for agents: make one in half a second, run commands (long ones too), read and write its files, reach its servers, save it as a snapshot.',
      '',
      '- **Long commands:** a command still running after `wait` answers `202` with `Location`; `GET` it with `?wait=25` until `status` is not `running`, and read `/output` by byte offset (or follow it live as server-sent events).',
      '- **Many at once:** `POST /machines/{id}/fork` copies a machine `count` times; `POST /machines/{id}/scripts` runs a whole script as one command.',
      '- **What happened:** `GET /api/v1/events?after=&wait=25` (or signed webhooks): machines stopping and why, commands ending, connections refused.',
      '- **Auth:** `AUTH=keys` (the image’s default) asks for a key: `ADMIN_KEY` sees everything and makes keys for apps with `POST /api/keys`, each seeing only its own machines; agents can also sign in with OAuth, approved with the admin key. `AUTH=open` (local runs) lets anyone in.',
      '- **Agent guide:** [/llms.txt](/llms.txt). **MCP:** `/mcp`.',
    ].join('\n'),
    tags: [...FEATURES.map((feature) => feature.tag), KEYS_TAG, TELEMETRY_TAG],
    // AUTH=keys asks every caller for a key; otherwise (a local box, by decision) the API and MCP are open
    auth: {
      realm: 'loaner',
      keys: apiKeys,
      storedKeys: storedKeysOf(db),
      access,
      // An upload link is its own key (features/deployments)
      open: [
        APPROVE_PATH,
        `${UPLOADS}/*`,
        `${ARTIFACT_UPLOADS}/*`,
        `${LOOKS_PATH}/*`,
        ...(open ? ['/api/*', '/mcp'] : []),
      ],
    },
    oauth,
    // brand/ (`npx @escalay/kit brand` renders it): the favicon and icons, and the name MCP, the docs and the guide show
    brand: createBrand(BRAND, BRAND_ASSETS),
    address,
    // In the database, so every instance (each Worker isolate) shares Idempotency-Key answers
    guards: { store: await dbGuardStore(db) },
  })
  if (oauth) registerSignIn(app, oauth, adminHash)
  // OAuth is off without its key: its metadata names the setting rather than answering a bare 404
  if (!oauth)
    app.get('/.well-known/oauth-*', (c) =>
      problemResponse(c, 'not_found', {
        detail:
          'OAuth is off here: set OAUTH_SIGNING_KEY (`npx @escalay/kit env --write` makes one locally) to let agents sign in.',
      }),
    )
  // A switchable feature sees the app through its gate, so every route it adds answers 403 feature_disabled while off
  const flags = flagsOf(db, env)
  const stateDir = env.STATE_DIR ?? '.state'
  const events = await createEvents(db)
  // Deliveries run on a timer here (Node); on Workers this is queueJobs(env.JOBS). Held while the switch is off
  const webhooks: Webhooks = await createWebhooks({
    db,
    events,
    jobs: timerJobs<DeliveryJob>((job) => webhooks.deliver(job.deliveryId)),
    enabled: () => flags.isOn('webhooks', {}, { fresh: true }),
  })
  const driverList = drivers ?? driversFrom(env, instanceOf(stateDir))
  const machines = createPool({
    drivers: driverList,
    repo: machinesRepo(db),
    events,
    // Each machine's policy and refusals; its driver enforces the policy
    network: createNetwork(events),
    limits: {
      ...DEFAULT_LIMITS,
      maxMachines: Number(env.MAX_MACHINES ?? DEFAULT_LIMITS.maxMachines),
      defaultMemoryMiB: Number(env.MACHINE_MEMORY_MIB ?? DEFAULT_LIMITS.defaultMemoryMiB),
      defaultDiskMiB: Number(env.MACHINE_DISK_MIB ?? DEFAULT_LIMITS.defaultDiskMiB),
      warmMachines: Number(env.WARM_MACHINES ?? 0),
      warmTemplates: warmTemplatesOf(env.WARM_TEMPLATES),
    },
    logsDir: join(stateDir, 'machines'),
    warmTemplate: async (name) => {
      const row = await templatesRepo(db).get(name)
      if (row?.status !== 'ready' || !row.readyAt) return undefined
      return {
        name,
        source: {
          ...(row.image ? { image: row.image } : {}),
          ...(row.dockerfile ? { dockerfile: row.dockerfile } : {}),
          ...(row.memoryMiB ? { memoryMiB: row.memoryMiB } : {}),
        },
        distro: row.distro ?? 'debian',
        runtime: (row.runtime ?? 'container') as Runtime,
        version: row.readyAt,
      }
    },
  })
  const parts: Parts = {
    access: createAccess({ db, open, fixedKeys }),
    events,
    webhooks,
    machines,
    commands: createRunner({ repo: commandsRepo(db), pool: machines, logsDir: join(stateDir, 'commands') }),
    snapshots: snapshotStore(db, join(stateDir, 'snapshots')),
    updates: createUpdates({ env, stateDir, current: VERSION }),
    people: createPeople(db),
    data: createDataStore({
      dir: join(stateDir, 'data'),
      ...(env.DATA_MAX_MIB ? { maxBytes: Number(env.DATA_MAX_MIB) * 1024 * 1024 } : {}),
    }),
    dataRules: rulesRepo(db),
    locks: createLocks(db),
    look: createLook({
      dir: join(stateDir, 'looks'),
      browse:
        browse ??
        machineBrowser({
          pool: machines,
          templates: templatesRepo(db),
          hosts: [...LIBRARIES, FONTS.styles, FONTS.files].map((one) => `${new URL(one).host}:443`),
        }),
    }),
    artifacts: createArtifacts({
      db,
      dir: join(stateDir, 'artifacts'),
      ...(env.ARTIFACT_VERSIONS ? { keepVersions: Math.max(1, Number(env.ARTIFACT_VERSIONS)) } : {}),
    }),
  }
  // Keys made through the API (mk_…), beside the deployment's own; a made key reaches only its own machines (access)
  await registerKeys(app, { db, fixedKeys, keyPrefix: 'mk' })
  // The daily usage report, switched like any feature (`usage-report`), its routes for whoever reaches everything
  const usage = usageReport({
    version: VERSION,
    setup: {
      install: env.LOANER_INSTALL,
      publicHost: env.PUBLIC_HOST,
      runtimes: driverList.map((driver) => driver.capabilities.runtime),
      gvisor: env.DOCKER_RUNTIME === 'runsc',
      engines: driverList.some((driver) => driver.capabilities.runtime === 'container')
        ? Math.max(1, (env.DOCKER_ENGINES ?? '').split(',').filter(Boolean).length)
        : 0,
      auth: open ? 'open' : 'keys',
      oauth: Boolean(oauth),
    },
    switch: {
      isOn: () => flags.isOn('usage-report', {}, { fresh: true }),
      set: (on, by) => flags.set({ key: 'usage-report', on, by }),
    },
  })
  await usage.register(app, {
    db,
    isOwner: (c) => parts.access.seesAll(callerOf(c)),
    env: () => telemetryEnv(env),
  })
  for (const feature of FEATURES)
    await feature.register(feature.switch ? flags.gated(app, feature.switch) : app, { db, flags, env, parts })
  // guide/ as a module (`pnpm guide` writes it), so it serves the same on Workers, which can't read a folder
  serveGuide(app, { files: GUIDE_FILES, vars: () => ({}), full: ['llms.txt', 'agents/*', 'skills/*'] })
  // The product's own skills (guide/skills/), offered over MCP too: as skills, and each playbook as a prompt
  const { prompts, skills } = await guideSkills({ files: GUIDE_FILES })
  const factory = mcpServerFactory({
    info: { name: 'loaner', version: VERSION },
    instructions:
      'Loaner puts things online and lends you Linux machines. A page to look at or fill in together (a report, dashboard, document, tracker, poll, small tool): publish_artifact, online at once with no machine and no build; read artifact_guide first, and look_at_artifact before you hand it over. It has a live database (db_query, db_write) and people you invite by name (invite_to_artifact). An app with a server or a build step, or a repository: deploy_app, which gives it a URL that stays (a folder on the user’s computer goes up with upload: true and the command it answers). lock_url puts a password on any of these. To run anything else: create_machine (name or labels it), then run_command, or run_script for many steps. A long command keeps running: follow it with get_command (wait 25) and read_output from the offset you have. Change files with edit_file, find code with search_files, try several fixes at once with fork_machine.  A "connection reset" may be the network rules: get_network says. The guide: /llms.txt.',
    tools: TOOLS,
    prompts,
    skills,
    callApi: inProcess(app),
    // A tool call holds a client at most ~50 s (a route's own wait of up to 20 s, then 30 s of polling): many give up
    // near 60 s. Past that the answer says how to follow it with get_command
    waitMs: 30_000,
  })
  mountMcp(app, { factory, allowedHostnames: [env.PUBLIC_HOST ?? 'localhost', 'localhost', '127.0.0.1'] })
  // kit:mounts
  // A shared port's host is answered before the API: its URL is the secret, its visitors hold no key. So is the check a
  // proxy makes before it asks for a certificate for one
  const hosts = portHosts({ template: env.PORTS_HOST, domain: env.PORTS_DOMAIN })
  const artifactsOn = () => flags.isOn('artifacts', {})
  const askTls = tlsAsk({
    db,
    hosts,
    publicHost: env.PUBLIC_HOST,
    alsoServed: async (name) => Boolean(await parts.artifacts.get(name)) && (await artifactsOn()),
  })
  const dataCalls = createDataEndpoint(parts.data)
  const serveAppData = appDataServer({ db, data: dataCalls, isOn: artifactsOn })
  const serveArtifact = artifactServer({
    artifacts: parts.artifacts,
    people: parts.people,
    data: dataCalls,
    rules: parts.dataRules,
    hosts,
    publicHost: env.PUBLIC_HOST,
    addressHeader: env.ADDRESS_HEADER,
    isOn: artifactsOn,
  })
  // Before whatever serves the host: a locked URL asks for its password first
  const askPassword = lockGate({
    locks: parts.locks,
    hosts,
    publicHost: env.PUBLIC_HOST,
    addressHeader: env.ADDRESS_HEADER,
    titleOf: async (name) => (await parts.artifacts.get(name))?.title,
    isKnown: serveArtifact.isKnown,
  })
  const servePort = sharedPortServer({ db, pool: machines, hosts, publicHost: env.PUBLIC_HOST })
  const machineByName = byName(machines.named)
  const api = app.fetch.bind(app)
  app.fetch = async (request, ...rest) =>
    (await askTls(request)) ??
    (await askPassword(request)) ??
    (await serveArtifact.serve(request)) ??
    (await servePort(request)) ??
    (await serveAppData(request)) ??
    ownFile(request) ??
    api(await machineByName(request), ...rest)
  // The server sends the usage report once a day (src/server.ts); this says whether it went and why not
  return Object.assign(app, { sendUsage: () => usage.sendDaily(db, telemetryEnv(env)) })
}
