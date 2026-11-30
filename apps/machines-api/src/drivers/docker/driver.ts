/**
 * The docker driver: machines as containers, on one Docker engine or spread over several (`DOCKER_ENGINES`).
 * A new machine goes to the engine running the fewest, trying the next when one fails (which then rests a while); a
 * copy of a snapshot or a fork stays on its source's engine, where its image is. Each engine is its own `engine.ts`,
 * with its own gateway.
 */
import Docker from 'dockerode'
import type { Driver, Guest } from '../index.js'
import { CAPABILITIES, DISTROS, engineDriver } from './engine.js'

export { DISTROS }

export interface DockerDriverOptions {
  /** The engines, in a fixed order (a machine's handle names its engine by place; default: this box's). */
  engines?: Docker[]
  /** Prefixes every container, volume and label this driver makes, so two APIs can share an engine. */
  namespace?: string
  /** A container runtime for machines, e.g. `runsc` (gVisor) for a stronger wall than plain namespaces. */
  runtime?: string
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

/** `2.ab12…` is engine 2's guest `ab12…`; a bare id is engine 0's (handles from before there were several). */
const parseHandle = (handle: string) => {
  const dot = handle.indexOf('.')
  return dot < 0 ? { engine: 0, id: handle } : { engine: Number(handle.slice(0, dot)), id: handle.slice(dot + 1) }
}

/** How long an engine that failed a boot goes to the back of the line. */
const REST_MS = 30_000

const savedOn = (bytes: Uint8Array) => (JSON.parse(new TextDecoder().decode(bytes)) as { engine?: number }).engine ?? 0

export const dockerDriver = ({ engines = [new Docker()], namespace, runtime }: DockerDriverOptions = {}): Driver => {
  const parts = engines.map((docker) => engineDriver({ docker, namespace, runtime }))
  const running = parts.map(() => 0)
  /** When an engine that just failed a boot may be tried first again: until then it goes last. */
  const restingUntil = parts.map(() => 0)
  const engineOf = new WeakMap<Guest, number>()

  /** A guest of engine `index` (already counted), uncounted when it ends, its handle naming the engine. */
  const own = (index: number, guest: Guest) => {
    void guest.exited.then(() => running[index]!--)
    engineOf.set(guest, index)
    return Object.assign(guest, { handle: `${index}.${guest.handle}` })
  }

  /** Boots on engine `index`, counted from the moment it is picked, so machines made at once spread out. */
  const bootOn = async (index: number, spec: Parameters<Driver['boot']>[0]) => {
    running[index]!++
    try {
      return own(index, await partOf(index).boot(spec))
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

  return {
    name: 'docker',
    capabilities: CAPABILITIES,
    distros: DISTROS,
    prepare: async () => {
      const results = await Promise.allSettled(parts.map((part) => part.prepare!()))
      const failed = results.flatMap((result, index) =>
        result.status === 'rejected' ? [`engine ${index}: ${(result.reason as Error).message}`] : [],
      )
      if (failed.length === parts.length) throw new Error(failed.join('; '))
      for (const line of failed) console.error(`docker ${line}`)
    },
    boot: async (spec) => {
      if (spec.snapshot) {
        return bootOn(savedOn(spec.snapshot), spec)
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
      const guest = await parts[engine]?.adopt!(id, spec)
      if (!guest) return undefined
      running[engine]!++
      return own(engine, guest)
    },
    sweep: async (keep) => {
      // An engine that can't be reached now is swept on a later start
      await Promise.allSettled(
        parts.map((part, index) =>
          part.sweep!(keep.map(parseHandle).flatMap((handle) => (handle.engine === index ? [handle.id] : []))),
        ),
      )
    },
    usage: async () => {
      // One call per engine; an engine that can't answer now is checked next time
      const used = await Promise.allSettled(parts.map((part) => part.usage!()))
      return Object.fromEntries(
        used.flatMap((result, index) =>
          result.status === 'fulfilled'
            ? Object.entries(result.value).map(([id, bytes]) => [`${index}.${id}`, bytes] as const)
            : [],
        ),
      )
    },
    save: async (guest) => {
      const index = engineOf.get(guest) ?? 0
      const saved = JSON.parse(new TextDecoder().decode(await partOf(index).save!(guest))) as object
      return new TextEncoder().encode(JSON.stringify({ ...saved, engine: index }))
    },
    discard: async (bytes) => partOf(savedOn(bytes)).discard!(bytes),
    stop: async () => {
      await Promise.all(parts.map((part) => part.stop()))
    },
  }
}
