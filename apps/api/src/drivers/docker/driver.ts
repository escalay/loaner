/**
 * The docker driver: machines as containers, on one Docker engine or spread over several (`DOCKER_ENGINES`).
 * A new machine goes to the engine running the fewest, trying the next when one fails (which then rests a while); a
 * copy of a snapshot or a fork stays on its source's engine, where its image is. A machine's handle names its engine
 * by the engine's own ID (`docker info`), so the list can be reordered or grown. Each engine is its own `engine.ts`,
 * with its own gateway.
 */
import Docker from 'dockerode'
import type { Capabilities, Driver, Guest } from '../index.js'
import { CAPABILITIES, DISTROS, engineDriver } from './engine.js'

export { DISTROS }

export interface DockerDriverOptions {
  /** The engines, in any order (default: this box's). */
  engines?: Docker[]
  /** Prefixes every container, volume and label this driver makes, so two APIs can share an engine. */
  namespace?: string
  /** A container runtime for machines, e.g. `runsc` (gVisor) for a stronger wall than plain namespaces. */
  runtime?: string
  /** The API this driver works for: it claims the namespace on each engine, and another API is refused it. */
  instance?: string
}

/** One engine address as dockerode's options: `unix:///var/run/docker.sock`, `tcp://host:2375`, `ssh://user@host`. */
const engineAt = (host: string) => {
  const url = new URL(host)
  if (url.protocol === 'unix:') return new Docker({ socketPath: url.pathname })
  if (url.protocol === 'ssh:')
    return new Docker({
      protocol: 'ssh',
      host: url.hostname,
      port: Number(url.port || 22),
      username: url.username || undefined,
    })
  return new Docker({ protocol: 'http', host: url.hostname, port: Number(url.port || 2375) })
}

/** The engines a comma-separated list names (`DOCKER_ENGINES`), or the default one (Docker's `DOCKER_HOST`, or this box's). */
export const enginesFrom = (hosts: string | undefined) => {
  const list = (hosts ?? '')
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean)
  return list.length ? list.map(engineAt) : [new Docker()]
}

/**
 * `<engine id>.<guest>`. A number in place of the engine id is a place in the list, and a bare guest is the first
 * engine's: handles from before engines were named.
 */
const parseHandle = (handle: string) => {
  const dot = handle.indexOf('.')
  return dot < 0 ? { engine: '0', id: handle } : { engine: handle.slice(0, dot), id: handle.slice(dot + 1) }
}

/** How long an engine that failed a boot goes to the back of the line. */
const REST_MS = 30_000

const savedOn = (bytes: Uint8Array) =>
  String((JSON.parse(new TextDecoder().decode(bytes)) as { engine?: string | number }).engine ?? 0)

export const dockerDriver = ({
  engines = [new Docker()],
  namespace,
  runtime,
  instance,
}: DockerDriverOptions = {}): Driver => {
  const parts = engines.map((docker) => engineDriver({ docker, namespace, runtime, instance }))
  const running = parts.map(() => 0)
  /** When an engine that just failed a boot may be tried first again: until then it goes last. */
  const restingUntil = parts.map(() => 0)
  const engineOf = new WeakMap<Guest, number>()
  /** Each engine's own ID, asked once it answers (one that can't be asked now is asked again next time). */
  const ids: (string | undefined)[] = parts.map(() => undefined)
  const idOf = async (index: number) =>
    (ids[index] ??= ((await engines[index]!.info()) as { ID: string }).ID.replaceAll('.', '-'))

  /** The engine a handle or a saved snapshot names: by its ID, or by its place for older ones (-1: none here). */
  const engineNamed = async (name: string) => {
    if (/^\d+$/.test(name)) return Number(name) < parts.length ? Number(name) : -1
    const found = await Promise.all(
      parts.map((_, index) =>
        idOf(index).then(
          (id) => (id === name ? index : -1),
          () => -1,
        ),
      ),
    )
    return found.find((index) => index >= 0) ?? -1
  }

  /** A guest of engine `index` (already counted), uncounted when it ends, its handle naming the engine by ID. */
  const own = async (index: number, guest: Guest) => {
    void guest.exited.then(() => running[index]!--)
    engineOf.set(guest, index)
    const engine = await idOf(index).catch(() => String(index))
    return Object.assign(guest, { handle: `${engine}.${guest.handle}` })
  }

  /** Boots on engine `index`, counted from the moment it is picked, so machines made at once spread out. */
  const bootOn = async (index: number, spec: Parameters<Driver['boot']>[0]) => {
    running[index]!++
    try {
      return await own(index, await partOf(index).boot(spec))
    } catch (error) {
      running[index]!--
      restingUntil[index] = Date.now() + REST_MS
      throw error
    }
  }

  const partOf = (index: number) => {
    const part = parts[index]
    if (!part) throw new Error(`no docker engine ${index}: DOCKER_ENGINES names ${parts.length}`)
    return part
  }

  /** Its own copy: `arch` is the engines' once they answer, `mixed` when they differ. */
  const capabilities: Capabilities = { ...CAPABILITIES }
  const learnArch = async () => {
    const answers = await Promise.allSettled(engines.map((docker) => docker.info()))
    const archs = new Set(
      answers.flatMap((answer) =>
        answer.status === 'fulfilled' ? [(answer.value as { Architecture: string }).Architecture] : [],
      ),
    )
    if (archs.size) capabilities.arch = archs.size === 1 ? [...archs][0]! : 'mixed'
  }

  return {
    name: 'docker',
    capabilities,
    distros: DISTROS,
    prepare: async () => {
      void learnArch().catch(() => undefined)
      const results = await Promise.allSettled(parts.map((part) => part.prepare!()))
      const failed = results.flatMap((result, index) =>
        result.status === 'rejected' ? [`engine ${index}: ${(result.reason as Error).message}`] : [],
      )
      if (failed.length === parts.length) throw new Error(failed.join('; '))
      for (const line of failed) console.error(`docker ${line}`)
    },
    boot: async (spec) => {
      if (spec.snapshot) {
        const index = await engineNamed(savedOn(spec.snapshot))
        if (index < 0) throw new Error('the engine this snapshot was saved on is not in DOCKER_ENGINES any more')
        return bootOn(index, spec)
      }
      // The least busy first; an engine that fails (down, full) gives the machine to the next
      const resting = (index: number) => (restingUntil[index]! > Date.now() ? 1 : 0)
      const order = parts
        .map((_, index) => index)
        .sort((a, b) => resting(a) - resting(b) || running[a]! - running[b]! || a - b)
      let last: unknown
      for (const index of order)
        try {
          return await bootOn(index, spec)
        } catch (error) {
          last = error
        }
      throw last
    },
    adopt: async (handle, spec) => {
      const { engine, id } = parseHandle(handle)
      const index = await engineNamed(engine)
      const guest = index < 0 ? undefined : await parts[index]!.adopt!(id, spec)
      if (!guest) return undefined
      running[index]!++
      return own(index, guest)
    },
    sweep: async (keep) => {
      // An engine that can't be reached now is swept on a later start
      const handles = await Promise.all(
        keep.map(async (handle) => ({ ...parseHandle(handle), index: await engineNamed(parseHandle(handle).engine) })),
      )
      await Promise.allSettled(
        parts.map((part, index) =>
          part.sweep!(handles.flatMap((handle) => (handle.index === index ? [handle.id] : []))),
        ),
      )
    },
    template: async (source) => {
      // Every engine gets it now, so a machine from it boots at once wherever it goes
      const built = await Promise.allSettled(parts.map((part) => part.template!(source)))
      const first = built.find((result) => result.status === 'fulfilled')
      if (!first) throw (built[0] as PromiseRejectedResult).reason
      return first.value
    },
    usage: async () => {
      // One call per engine; an engine that can't answer now is checked next time
      const used = await Promise.allSettled(
        parts.map(async (part, index) => ({ engine: await idOf(index), bytes: await part.usage!() })),
      )
      return Object.fromEntries(
        used.flatMap((result) =>
          result.status === 'fulfilled'
            ? Object.entries(result.value.bytes).map(([id, bytes]) => [`${result.value.engine}.${id}`, bytes] as const)
            : [],
        ),
      )
    },
    save: async (guest) => {
      const index = engineOf.get(guest) ?? 0
      const saved = JSON.parse(new TextDecoder().decode(await partOf(index).save!(guest))) as object
      return new TextEncoder().encode(JSON.stringify({ ...saved, engine: await idOf(index) }))
    },
    discard: async (bytes) => {
      const index = await engineNamed(savedOn(bytes))
      if (index >= 0) await parts[index]!.discard!(bytes)
    },
    stop: async () => {
      await Promise.all(parts.map((part) => part.stop()))
    },
  }
}
