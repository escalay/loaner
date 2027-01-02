/**
 * One deployment, from code to a served URL: a machine from the `node` template, the code put in ~/app (an upload, a
 * git clone, or a folder copied from another machine), its plan read from its files, then install, build and start
 * as commands (their output stays readable), the port waited for and shared. A step that fails ends it as `failed`
 * with the step and the end of its output; the machine it served from before (a redeploy) keeps serving until the new
 * one is ready, then goes.
 */
import type { Runner } from '../commands/runner.js'
import { run, text, writeBytes } from '../files/shell.js'
import type { MachinePool } from '../machines/pool.js'
import { LISTENING_SH, parseListening, type Listener } from '../ports/listening.js'
import type { TemplatesRepo } from '../templates/repo.js'
import type { Guest, Runtime } from '../../drivers/index.js'
import { planOf, SERVE_MJS, type LoanerJson } from './detect.js'
import {
  TOOLS_MJS,
  TOOLS_MJS_PATH,
  TOOLS_PATH,
  toolchainEnv,
  toolchainOf,
  type ToolchainPackageJson,
  type VersionFiles,
} from './toolchain.js'
import type { DeploymentsRepo } from './repo.js'
import type { DeploymentRow } from './schema.js'

const TEMPLATE = 'node'
const APP = '~/app'
const SERVE = '/home/user/.loaner/serve.mjs'
const PID = '/home/user/.loaner/app.pid'
const TEMPLATE_WAIT_MS = 10 * 60_000
const STEP_SECONDS = 900
const START_SECONDS = 90

/** The files a plan is read from, each after a `::file <name>` line (`.` lists the folder); a lockfile's top only. */
const READ_PROJECT_SH = [
  'cd -- "$p" || exit 0',
  'printf "\\n::file .\\n"; ls -A1',
  'for f in package.json loaner.json .nvmrc .node-version .tool-versions; do [ -f "$f" ] && printf "\\n::file %s\\n" "$f" && cat "$f"; done',
  '[ -f pnpm-lock.yaml ] && printf "\\n::file pnpm-lock.yaml\\n" && head -n 3 pnpm-lock.yaml',
  'true',
].join('\n')

/** A monorepo's app folder takes the Node pin files at the repository's top that it has none of. */
const PIN_FILES_FROM_TOP =
  'for f in .nvmrc .node-version .tool-versions; do [ -e "$f" ] || [ ! -f ~/.loaner/repo/"$f" ] || cp ~/.loaner/repo/"$f" .; done'

/**
 * Why a started app didn't serve on its port, naming the ports it listens on instead and the two ways to fix it: its
 * own code on $PORT, or loaner.json's `port` for an app whose port is fixed.
 */
export const notServing = (port: number, seconds: number, listening: Listener[]) => {
  const others = listening.filter((one) => one.port !== port)
  const where = (one: Listener) => `${one.address}:${one.port}${one.command ? ` (${one.command})` : ''}`
  const local = listening.find((one) => one.port === port && !one.reachable)
  if (local) return `It listens on ${where(local)}, which Loaner can’t reach: listen on 0.0.0.0 (HOST is set to it).`
  if (others.length)
    return `Nothing answered on port ${port} after ${seconds} s, but it listens on ${others.map(where).join(', ')}: make it listen on $PORT (${port}) on 0.0.0.0, or set "port": ${others[0]!.port} in a loaner.json.`
  return `Nothing answered on port ${port} after ${seconds} s: the start command must listen on $PORT (${port}) on 0.0.0.0.`
}

/** Why a step failed, with the end of what it printed. */
class StepFailed extends Error {}
/** A newer deploy of the same name took over: this one stops quietly. */
class Superseded extends Error {}

/**
 * Why a step's command was killed with exit 137: almost always the machine running out of memory (a build's image
 * optimisation, a big bundle). Names the memory to ask for next, or what to do when this is already the most.
 */
export const ranOutOfMemory = (step: string, memoryMiB: number, maxMemoryMiB: number) =>
  memoryMiB >= maxMemoryMiB
    ? `${step} was killed (exit 137): it ran out of memory with ${memoryMiB} MiB, the most this server gives a machine. Make the ${step} lighter (fewer or smaller images to optimise, less at once), or build elsewhere and deploy the built folder with "static" in a loaner.json.`
    : `${step} was killed (exit 137): it ran out of memory with ${memoryMiB} MiB. Deploy it again with memoryMiB ${Math.min(memoryMiB * 2, maxMemoryMiB)} (up to ${maxMemoryMiB} on this server).`

export interface PipelineContext {
  /** The memory a deployment's machine gets unless it asks for its own, and the most a machine may have. */
  memoryMiB: number
  maxMemoryMiB: number
  pool: MachinePool
  commands: Runner
  repo: DeploymentsRepo
  templates: TemplatesRepo
  share: (machineId: string, port: number) => Promise<string>
}

export interface PipelineInput {
  row: DeploymentRow
  /** The code as a tar.gz, for an upload. */
  archive?: Uint8Array
  /** For a private git repository: used for the clone, never kept. */
  gitToken?: string
  /** The machine a source folder is copied from, already checked as the caller's. */
  sourceMachine?: string
  /** False once a newer deploy of this name started: this one then stops at its next step. */
  isCurrent: () => boolean
}

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

/** The last lines a command printed, for a failure's message. */
const tailOf = async (commands: Runner, id: string) => {
  const log = commands.logOf(id)
  if (!log) return ''
  const slice = await log.read(Math.max(0, log.size - 2_000), 2_000)
  return text(slice.bytes).trim().split('\n').slice(-12).join('\n')
}

/** The environment an app's build and start get: its own, then PORT and HOST, with npm's notices off. */
/** Where its data calls go, as a network rule: `host:port`. */
const dataHost = (row: Pick<DeploymentRow, 'env'>) => {
  const url = new URL(row.env.LOANER_DATA_URL!)
  return `${url.hostname}:${url.port || (url.protocol === 'https:' ? 443 : 80)}`
}

export const appEnv = (row: Pick<DeploymentRow, 'env'>, port: number) => ({
  // npm's update and funding notices would fill the build log
  NPM_CONFIG_UPDATE_NOTIFIER: 'false',
  NPM_CONFIG_FUND: 'false',
  ...row.env,
  PORT: String(port),
  HOST: '0.0.0.0',
})

/**
 * Starts an app's start command in ~/app, after stopping what an earlier start left running (its process group, by
 * the pid it wrote): on an engine that outlived a Loaner restart, it would still hold the port.
 */
export const launch = async (
  commands: Runner,
  guest: Guest,
  machineId: string,
  { startCmd, port, env }: { startCmd: string; port: number; env: Record<string, string> },
) => {
  await writeBytes(guest, SERVE, new TextEncoder().encode(SERVE_MJS))
  await run(
    guest,
    'pid=$(cat "$p" 2>/dev/null) && [ -n "$pid" ] || exit 0; kill -TERM -"$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null; for i in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$pid" 2>/dev/null || exit 0; sleep 0.5; done; kill -KILL -"$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null; true',
    PID,
  )
  return commands.start(machineId, {
    cmd: `echo $$ > ${PID}\n${startCmd}`,
    cwd: APP,
    env: { ...appEnv({ env }, port), HOSTNAME: '0.0.0.0', NODE_ENV: 'production', LOANER_SERVE: SERVE },
    timeoutSeconds: 0,
  })
}

/** The start command a plan runs: its own, or the static server on its folder. */
const startOf = (plan: { start: string | null; staticDir: string | null }) =>
  plan.start ?? `exec node "$LOANER_SERVE" ${quote(plan.staticDir ?? '.')}`

export const runPipeline = async (context: PipelineContext, input: PipelineInput) => {
  const { pool, commands, repo, templates } = context
  const { row } = input
  const memoryMiB = row.memoryMiB ?? context.memoryMiB
  // Starts with the serving version's app, if any: its log stays readable until the new one starts
  const ran: Record<string, string> = { ...row.commands }
  const serving = row.commands.start
  // Changed only inside `at`, so held in an object: the compiler would read a plain let as never changing
  const now = { step: 'machine' as NonNullable<DeploymentRow['step']> }
  let machineId: string | null = null
  const at = async (next: NonNullable<DeploymentRow['step']>) => {
    if (!input.isCurrent()) throw new Superseded()
    now.step = next
    await repo.update(row.name, { status: 'building', step: next, commands: ran })
  }
  /** Runs one step's command in ~/app to its end, or fails the step with what it printed. */
  const command = async (name: NonNullable<DeploymentRow['step']>, cmd: string, env: Record<string, string>) => {
    await at(name)
    const started = await commands.start(machineId!, { cmd, cwd: APP, env, timeoutSeconds: STEP_SECONDS })
    ran[name] = started.id
    await repo.update(row.name, { commands: ran })
    await commands.waitEnd(started.id, STEP_SECONDS + 5)
    if (started.exitCode === 137)
      throw new StepFailed(
        `${ranOutOfMemory(name, memoryMiB, context.maxMemoryMiB)}\n${await tailOf(commands, started.id)}`,
      )
    if (started.state !== 'exited' || started.exitCode !== 0)
      throw new StepFailed(
        `${name} (${cmd}) ${started.state === 'exited' ? `exited ${started.exitCode}` : started.state}:\n${await tailOf(commands, started.id)}`,
      )
  }

  try {
    await at('machine')
    let template = await templates.get(TEMPLATE)
    // On a server's first minutes it is still being built: a deploy waits for it instead of failing
    for (const until = Date.now() + TEMPLATE_WAIT_MS; template?.status === 'building' && Date.now() < until;) {
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      template = await templates.get(TEMPLATE)
    }
    if (template?.status !== 'ready')
      throw new StepFailed(
        `The "${TEMPLATE}" template isn't built on this server${template ? ` (${template.status})` : ''}: set TEMPLATES_BUILTIN=node.`,
      )
    const machine = await pool.create({
      template: {
        name: TEMPLATE,
        source: {
          ...(template.image ? { image: template.image } : {}),
          ...(template.dockerfile ? { dockerfile: template.dockerfile } : {}),
        },
        distro: template.distro ?? 'debian',
        runtime: (template.runtime ?? 'container') as Runtime,
        version: template.readyAt ?? undefined,
      },
      labels: { deployment: row.name },
      owner: row.owner,
      memoryMiB,
      ...(row.ttlMinutes ? { ttlMinutes: row.ttlMinutes } : {}),
      // Its database is on this server, whose name may lead to a private address: named, so its server reaches it
      ...(row.dataToken ? { network: { mode: 'open' as const, allow: [dataHost(row)], deny: [] } } : {}),
    })
    machineId = machine.id
    // The record keeps the machine it serves from until this one is ready, so a failed redeploy leaves it serving
    const guest = await pool.guestOf(machineId)

    await at('source')
    const source = row.source
    if (source.type === 'archive' || source.type === 'machine') {
      let bytes = input.archive
      if (source.type === 'machine') {
        const from = await pool.guestOf(input.sourceMachine ?? source.machine)
        const packed = await run(
          from,
          '[ -d "$p" ] || { echo "no folder $p" >&2; exit 2; }; cd -- "$p" && tar -czf - --exclude=./node_modules .',
          source.path,
        )
        if (packed.exitCode !== 0)
          throw new StepFailed(`Copying ${source.path} from ${source.machine}: ${text(packed.stderr).trim()}`)
        bytes = packed.stdout
      }
      const unpacked = await run(guest, 'mkdir -p -- "$p" && cd -- "$p" && tar -xzf -', APP, { input: bytes! })
      if (unpacked.exitCode !== 0) throw new StepFailed(`Unpacking the code: ${text(unpacked.stderr).trim()}`)
    } else {
      const url = input.gitToken
        ? source.url.replace('https://', `https://x-access-token:${input.gitToken}@`)
        : source.url
      // The URL goes in the environment, never into the command line a command record keeps; a monorepo's app
      // folder (path) becomes ~/app
      const clone = `git clone --depth 1 ${source.ref ? `--branch ${quote(source.ref)} ` : ''}"$LOANER_GIT_URL"`
      // The step runs in ~/app, so it has to exist before the clone fills it
      await run(guest, 'mkdir -p -- "$p"', APP)
      await command(
        'source',
        source.path
          ? `${clone} ~/.loaner/repo && cp -a ~/.loaner/repo/${quote(source.path)}/. . && ${PIN_FILES_FROM_TOP} && rm -rf ~/.loaner/repo`
          : `${clone} . && git remote set-url origin "$LOANER_GIT_SOURCE"`,
        // The clone's own remote keeps the URL without the token
        { LOANER_GIT_URL: url, LOANER_GIT_SOURCE: source.url, GIT_TERMINAL_PROMPT: '0' },
      )
    }

    await at('detect')
    const read = await run(guest, READ_PROJECT_SH, APP)
    const found = Object.fromEntries(
      text(read.stdout)
        .split('\n::file ')
        .slice(1)
        .map((part) => [part.slice(0, part.indexOf('\n')), part.slice(part.indexOf('\n') + 1)]),
    ) as Record<string, string>
    const parse = <T>(json: string | undefined, file: string): T | null => {
      if (!json?.trim()) return null
      try {
        return JSON.parse(json) as T
      } catch {
        throw new StepFailed(`${file} isn't valid JSON.`)
      }
    }
    const packageJson = parse<Parameters<typeof planOf>[0]['packageJson'] & ToolchainPackageJson>(
      found['package.json'],
      'package.json',
    )
    const plan = planOf({
      files: (found['.'] ?? '').split('\n').filter(Boolean),
      packageJson,
      loanerJson: parse<LoanerJson>(found['loaner.json'], 'loaner.json'),
    })
    if ('problem' in plan) throw new StepFailed(plan.problem)
    await repo.update(row.name, { framework: plan.framework, port: plan.port })

    // The Node and pnpm it asks for, when the machine's don't fit: set up in the install step, first on every
    // command's PATH after it (the start command too, as the supervisor runs it again)
    const toolchain = toolchainOf(packageJson, found as VersionFiles)
    const asks = toolchainEnv(toolchain)
    const tooled = (cmd: string) => (Object.keys(asks).length ? `${TOOLS_PATH}\n${cmd}` : cmd)
    const env = appEnv(row, plan.port)
    if (Object.keys(asks).length) {
      await writeBytes(guest, TOOLS_MJS_PATH, new TextEncoder().encode(TOOLS_MJS))
      await command('install', `node ${TOOLS_MJS_PATH}${plan.install ? ` && ${TOOLS_PATH} && ${plan.install}` : ''}`, {
        ...env,
        ...asks,
      })
    } else if (plan.install) await command('install', plan.install, env)
    if (plan.build) await command('build', tooled(plan.build), { ...env, NODE_ENV: 'production' })

    await at('start')
    const startCmd = tooled(startOf(plan))
    const started = await launch(commands, guest, machineId, { startCmd, port: plan.port, env: row.env })
    ran.start = started.id
    await repo.update(row.name, { commands: ran })
    for (const until = Date.now() + START_SECONDS * 1000; ;) {
      if (started.state !== 'running')
        throw new StepFailed(
          `It stopped before it served: ${started.state}${started.exitCode !== null ? ` ${started.exitCode}` : ''}:\n${await tailOf(commands, started.id)}`,
        )
      const listening = await run(guest, LISTENING_SH, '.').then((r) => parseListening(text(r.stdout)))
      if (listening.some((one) => one.port === plan.port && one.reachable)) break
      if (Date.now() > until)
        throw new StepFailed(
          `${notServing(plan.port, START_SECONDS, listening)}\n${await tailOf(commands, started.id)}`,
        )
      await new Promise((resolve) => setTimeout(resolve, 500))
    }

    await at('share')
    if (!input.isCurrent()) throw new Superseded()
    const slug = await context.share(machineId, plan.port)
    // Read now, not at the start: a deploy that ended meanwhile may have put its own machine there
    const previous = (await repo.get(row.name))?.machineId ?? null
    await repo.update(row.name, { status: 'ready', step: null, error: null, slug, machineId, startCmd, commands: ran })
    if (previous && previous !== machineId)
      await pool.stop(previous, 'requested', `replaced by a new deployment of ${row.name}`).catch(() => undefined)
  } catch (error) {
    if (error instanceof Superseded) {
      if (machineId)
        await pool.stop(machineId, 'requested', `a newer deployment of ${row.name} took over`).catch(() => undefined)
      return
    }
    const message = error instanceof StepFailed ? error.message : `${(error as Error).message}`
    // The version that served before goes on serving: its app is the one to supervise and to read
    if (serving) ran.start = serving
    else delete ran.start
    await repo.update(row.name, { status: 'failed', step: now.step, error: message.slice(-4_000), commands: ran })
    // A failed build's machine goes; one that started and failed later stays for its logs until its idle time
    if (machineId && now.step !== 'start' && now.step !== 'share')
      await pool.stop(machineId, 'requested', `its deployment ${row.name} failed`).catch(() => undefined)
  }
}
