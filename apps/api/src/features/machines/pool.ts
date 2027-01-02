/**
 * The live machines: each a guest its driver booted. The pool boots and restores them, keeps them
 * within the box's limits, stops the ones left idle, and says why each one ended. Its rows in the database outlive
 * the process; its guests don't, so a restart marks every machine it finds still "live" as lost.
 */
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { statsReader, type MachineStats } from '@loaner/machine'
import { newId, ProblemError } from '../../kit/index.js'
import { createLog, storedLog, type Log } from '../../kit/streams/index.js'
import { nodeLogFile, nodeLogFileReader } from '../../kit/streams/node-file.js'
import type { Events } from '../../kit/events/index.js'
import type { Network } from '../network/network.js'
import { DEFAULT_NETWORK, type NetworkPolicy } from '../../drivers/policy.js'
import type { Capabilities, Driver, Guest, Runtime, TemplateSource } from '../../drivers/index.js'
import type { MachinesRepo } from './repo.js'
import { CGROUP_SH, contained, parseCgroup, type CgroupSample } from './contained.js'
import { labelsOf, type Labels, type MachineRow, type StopReason } from './schema.js'

export interface PoolLimits {
  /** Machines running at once (default 8). */
  maxMachines: number
  /** Guest memory a machine gets unless it asks (default 1024 MiB), and the most it may ask for. */
  defaultMemoryMiB: number
  maxMemoryMiB: number
  /** Minutes a machine may sit idle before it is stopped, unless it asks (default 120). */
  defaultTtlMinutes: number
  /** When a boot counts as hung. Long: on a server's first boot, the machines' image may still be built. */
  bootMs: number
  /** What a machine may write to its disk unless it asks (default 10240 MiB), and the most it may ask for. */
  defaultDiskMiB: number
  maxDiskMiB: number
  /** Default machines kept booted ahead, so a plain create takes one instead of booting (default 0: none). */
  warmMachines?: number
  /** Machines kept booted ahead from container templates, by template name (WARM_TEMPLATES `node:3`). */
  warmTemplates?: Record<string, number>
}

export const DEFAULT_LIMITS: PoolLimits = {
  maxMachines: 8,
  defaultMemoryMiB: 1024,
  maxMemoryMiB: 4096,
  defaultTtlMinutes: 120,
  bootMs: 10 * 60_000,
  defaultDiskMiB: 10240,
  maxDiskMiB: 102400,
}

export interface MachineSpec {
  name?: string
  /** Who it is for (`ownerOf(caller)`); null while auth is open. */
  owner?: string | null
  labels?: Labels
  distro?: string
  memoryMiB?: number
  cpus?: number
  ttlMinutes?: number
  /** Resume this saved machine instead of booting: its distro, memory and CPUs come with it. */
  snapshot?: {
    id: string | null
    bytes: Uint8Array
    distro: string
    memoryMiB: number
    cpus: number
    /** Whether it had a network device; its copies must match. */
    networked: boolean
    /** What ran it: only a driver of that runtime can resume it. */
    runtime: Runtime
  }
  /** What it may reach (default open: the internet, not the box's LAN). */
  network?: NetworkPolicy
  /** The machine this one is a copy of. */
  forkedFrom?: string
  /** What runs it (default: the first driver's). */
  runtime?: Runtime
  /** The most it may write to its disk (default the server's). */
  diskMiB?: number
  /** Start from this template (built already): its name, what it is made from, the distro and runtime it runs. */
  template?: { name: string; source: TemplateSource; distro: string; runtime?: Runtime; version?: string }
}

/** The most copies one fork makes: each decodes the whole RAM image. */
export const MAX_FORKS = 10

export interface ForkSpec {
  count: number
  owner?: string | null
  /** Copies are `<name>-1` … `<name>-<count>`. */
  name?: string
  /** Over the source's labels. */
  labels?: Labels
  ttlMinutes?: number
}

export type ForkSlot = { index: number; machine: MachineRow } | { index: number; problem: ProblemError }

export const busySave = (error: Error) =>
  new ProblemError('conflict', {
    detail: `The machine could not be saved right now (${error.message}). Usually a command is busy moving data: wait for it or stop it (list_commands with state=running), then try again.`,
  })

const POWEROFF_GRACE_MS = 5_000
const MIB = 1024 * 1024
/** How often disk use is checked, and the share of its limit at which a machine is warned. */
const DISK_EVERY_MS = 60_000
const DISK_WARN_AT = 0.9
const REAP_EVERY_MS = 15_000
const PRUNE_EVERY_REAPS = 240
/** A machine's use is written down at most this often, so a busy agent doesn't write on every call. */
const TOUCH_EVERY_MS = 30_000

/**
 * When an idle machine stops, and when it is warned first (`machine.expiring`): five minutes before, or a quarter of
 * its time for a short one.
 */
export const expiryOf = (row: Pick<MachineRow, 'lastActiveAt' | 'ttlMinutes'>) => {
  const ttlMs = row.ttlMinutes * 60_000
  const expiresAt = Date.parse(row.lastActiveAt) + ttlMs
  return { expiresAt, warnAt: expiresAt - Math.min(5 * 60_000, ttlMs / 4) }
}

/** The 409 for a name a live machine has: it names that machine, and how to get it instead. */
export const nameTaken = (name: string, existing: string) =>
  new ProblemError('conflict', {
    detail: `Machine ${existing} is already called "${name}", and a name is one running machine's at a time. Use that machine (GET /api/v1/machines/${existing}), pick another name, or send ifExists: "return" to get it back instead of an error.`,
    extensions: { existing },
  })

/** Every pool made in this process, so a test run (or a shutdown) can stop them all. */
const pools = new Set<{
  stopAll(reason: string, options?: { keepAdoptable?: boolean }): Promise<void>
  checkDisks(): Promise<void>
  reap(): Promise<void>
}>()
/** Checks every pool's disks now, instead of on its next minute (tests). */
export const checkAllDisks = async () => {
  await Promise.all([...pools].map((pool) => pool.checkDisks()))
}

/** Runs every pool's idle check now, instead of on its next 15 s (tests). */
export const reapAll = async () => {
  await Promise.all([...pools].map((pool) => pool.reap()))
}

export const stopAllMachines = async (
  reason = 'the server is shutting down',
  options?: { keepAdoptable?: boolean },
) => {
  await Promise.all([...pools].map((pool) => pool.stopAll(reason, options)))
}

/**
 * Events it adds to the feed: `machine.created`, `machine.running`, `machine.stopping` (before a poweroff, so its
 * commands can end with the reason) and `machine.stopped` (`stopReason`, `endReason`), however it ended.
 */
/** A ready template warm machines boot from; `version` changes with each build, so older warm ones aren't handed out. */
export type WarmTemplate = NonNullable<MachineSpec['template']> & { version: string }

export const createPool = ({
  drivers,
  repo,
  events,
  network,
  limits = DEFAULT_LIMITS,
  logsDir,
  warmTemplate,
}: {
  /** What runs machines, one per runtime; the first is where a new machine goes. */
  drivers: readonly Driver[]
  repo: MachinesRepo
  events: Events
  network: Network
  limits?: PoolLimits
  logsDir?: string
  /** The ready build of a template WARM_TEMPLATES names, or undefined while it has none. */
  warmTemplate?: (name: string) => Promise<WarmTemplate | undefined>
}) => {
  if (logsDir) mkdirSync(logsDir, { recursive: true })
  const consolePath = (id: string) => (logsDir ? join(logsDir, `${id}.console.log`) : null)
  /** Each live machine's console, as a log read by offset (kept in a file when there is a folder for it). */
  const consoles = new Map<string, { log: Log; close: () => void }>()
  const readers = new Map<string, () => Promise<MachineStats>>()
  const cgroups = new Map<string, CgroupSample>()
  const diskUse = new Map<string, number>()
  const diskWarned = new Set<string>()
  const live = new Map<string, Guest>()
  /** Each machine being stopped now, so a second stop waits for the first instead of returning while it runs. */
  const stopping = new Map<string, Promise<void>>()
  /** Each live machine's owner, so every event about it carries one. */
  const owners = new Map<string, string | null>()
  const emit = (type: string, id: string, data?: Record<string, unknown>) =>
    events.emit(type, { subject: id, owner: owners.get(id) ?? null, ...(data ? { data } : {}) })
  /** Machines already warned that they are about to stop idle; a use clears it. */
  const warned = new Set<string>()
  /** When each machine's use was last written down (`TOUCH_EVERY_MS`). */
  const lastTouch = new Map<string, number>()
  /** Says whether a machine has work in flight (a running command), which keeps it from stopping idle. */
  let busy: (id: string) => boolean = () => false
  let reaps = 0
  /** Slots promised to boots in flight, so machines booting at once can't pass the limit together. */
  let reserved = 0
  /**
   * Machines booted ahead: an id and a running guest but no record, until a create that fits takes one. `key` is ''
   * for a default machine (WARM_MACHINES) and `name@version` for one from a template (WARM_TEMPLATES). Each holds a
   * slot, and gives it up to a boot that needs it.
   */
  const warm: { id: string; guest: Guest; key: string }[] = []
  const keyOf = (template: { name: string; version?: string }) => `${template.name}@${template.version ?? ''}`
  let warming = false
  /** A change came while a refill ran (a template built again): run once more after it, with fresh targets. */
  let refillAgain = false
  let closed = false
  const now = () => new Date().toISOString()

  /** Records how a machine ended, and says so on the feed. */
  const ended = async (id: string, status: 'stopped' | 'lost', stopReason: StopReason, reason: string) => {
    live.delete(id)
    readers.delete(id)
    cgroups.delete(id)
    diskUse.delete(id)
    diskWarned.delete(id)
    warned.delete(id)
    lastTouch.delete(id)
    const consoleLog = consoles.get(id)
    if (consoleLog) {
      consoles.delete(id)
      consoleLog.log.end()
      consoleLog.close()
    }
    await repo.update(id, { status, endedAt: now(), stopReason, endReason: reason })
    await emit('machine.stopped', id, { status, stopReason, endReason: reason })
    owners.delete(id)
    network.forget(id)
    void refill()
  }

  /** Free slots: the limit less what runs, what is booting and what is kept warm. */
  const free = () => Math.max(0, limits.maxMachines - live.size - reserved - warm.length)

  const byRuntime = new Map(drivers.map((driver) => [driver.capabilities.runtime, driver]))
  // Each driver gets ready now, so the first machine doesn't wait for images to build
  for (const driver of drivers)
    void driver.prepare?.().catch((error: Error) => console.error(`${driver.name} is not ready: ${error.message}`))
  const defaultRuntime = drivers[0]!.capabilities.runtime
  const templateRuntime = () => drivers.find((driver) => driver.capabilities.templates)?.capabilities.runtime
  const driverOf = (runtime: Runtime) => {
    const driver = byRuntime.get(runtime)
    if (!driver)
      throw new ProblemError('bad_request', {
        detail: `This server runs no ${runtime} machines; it runs ${[...byRuntime.keys()].join(', ')}.`,
      })
    return driver
  }
  /** Refuses what a machine's runtime can't do, before any slot is held. */
  const capable = (row: MachineRow, use: 'fork' | 'snapshot') => {
    const { capabilities } = driverOf(row.runtime)
    if ((use === 'fork' ? capabilities.fork : capabilities.snapshots) === 'none')
      throw new ProblemError('conflict', {
        detail: `A ${row.runtime} machine can’t ${use === 'fork' ? 'be forked' : 'be saved as a snapshot'} (its capabilities say so): install what you need on a new machine instead.`,
      })
    return driverOf(row.runtime)
  }
  /** A running machine as bytes to boot copies from; it keeps running. */
  const save = async (id: string, use: 'fork' | 'snapshot') => {
    const guest = await guestOf(id)
    const driver = capable((await repo.get(id))!, use)
    try {
      return await driver.save!(guest)
    } catch (error) {
      throw busySave(error as Error)
    }
  }

  /**
   * Holds `count` slots for boots about to start, or refuses them all: the caller releases each one as its boot ends
   * (`release`), whether it worked or not.
   */
  const reserve = (count: number) => {
    // A warm machine gives its slot up to a boot that needs it
    while (count > free() && warm.length) dropWarm(warm.pop()!)
    const open = free()
    if (count > open)
      throw new ProblemError('too_many_requests', {
        detail: `${count === 1 ? 'No machine slot is free' : `Only ${open} of the ${count} machines asked for fit`}: this server runs ${limits.maxMachines} at once, and ${live.size} ${live.size === 1 ? 'is' : 'are'} running${reserved ? ` and ${reserved} booting` : ''}. Delete one you are done with (DELETE /api/v1/machines/{id}; GET /api/v1/machines?status=running lists them), or wait for an idle one to stop.`,
        headers: { 'retry-after': '60' },
      })
    reserved += count
    let left = count
    return () => {
      if (left > 0) {
        left--
        reserved--
      }
    }
  }

  /**
   * Boots one machine; `release` frees the slot reserved for it (create reserves its own when not given one). A plain
   * create takes a warm machine instead, whose slot it already holds.
   */
  const create = async (spec: MachineSpec, release?: () => void): Promise<MachineRow> => {
    const index = release ? -1 : warmIndex(spec)
    const taken = index >= 0 ? warm.splice(index, 1)[0] : undefined
    if (taken) {
      const claim = { ...taken, claimed: false }
      try {
        return await boot(spec, claim)
      } catch (error) {
        // Refused before it became the machine (a name in use): it stays warm for the next one
        if (!claim.claimed) warm.unshift(taken)
        throw error
      } finally {
        void refill()
      }
    }
    const done = release ?? reserve(1)
    try {
      return await boot(spec)
    } finally {
      done()
    }
  }

  /**
   * The warm machine a create can take, or -1: a default one for the default runtime, distro and size, or one from
   * the same build of its template, at the default size or (a container, resized as it is taken) another; either with
   * network rules it can apply live.
   */
  const warmIndex = (spec: MachineSpec) => {
    if (!warm.length || spec.snapshot || spec.forkedFrom || (spec.cpus ?? 1) !== 1) return -1
    const resized = (spec.memoryMiB ?? limits.defaultMemoryMiB) !== limits.defaultMemoryMiB
    if (resized && (spec.runtime ?? spec.template?.runtime ?? defaultRuntime) !== 'container') return -1
    let runtime = defaultRuntime
    if (spec.template) {
      if (!spec.template.version || spec.template.source.memoryMiB) return -1
      if ((spec.runtime ?? spec.template.runtime ?? 'container') !== 'container') return -1
      runtime = 'container'
    } else if ((spec.runtime ?? defaultRuntime) !== defaultRuntime || (spec.distro ?? 'debian') !== 'debian') return -1
    const policy = spec.network ?? DEFAULT_NETWORK
    const applies =
      samePolicy(policy, DEFAULT_NETWORK) || (policy.mode !== 'off' && driverOf(runtime).capabilities.liveNetwork)
    if (!applies) return -1
    const key = spec.template ? keyOf(spec.template) : ''
    return warm.findIndex((one) => one.key === key)
  }

  const dropWarm = ({ id, guest }: { id: string; guest: Guest }) => {
    guest.stop()
    network.forget(id)
  }

  /** What the warm set should hold now: default machines, then each WARM_TEMPLATES template that has a ready build. */
  const warmTargets = async () => {
    const targets: { key: string; count: number; template?: WarmTemplate }[] = [
      { key: '', count: limits.warmMachines ?? 0 },
    ]
    if (!byRuntime.has('container')) return targets
    for (const [name, count] of Object.entries(limits.warmTemplates ?? {})) {
      const template = await warmTemplate?.(name).catch(() => undefined)
      if (template && (template.runtime ?? 'container') === 'container' && !template.source.memoryMiB)
        targets.push({ key: keyOf(template), count, template })
    }
    return targets
  }

  /**
   * Boots warm machines up to WARM_MACHINES while slots are free, one at a time; after a failure it tries again in a
   * minute rather than in a loop. A warm boot holds no slot while it runs, so it never makes a real create wait or
   * refuse: when it is ready and machines have taken every slot meanwhile, it is stopped instead of kept.
   */
  const refill = async () => {
    if (closed) return
    if (warming) {
      refillAgain = true
      return
    }
    warming = true
    try {
      const targets = await warmTargets()
      // A template rebuilt or gone since: its warm machines would start from the old build
      for (const stale of warm.filter((one) => !targets.some((target) => target.key === one.key))) {
        warm.splice(warm.indexOf(stale), 1)
        dropWarm(stale)
      }
      while (!closed && free() > 0) {
        const target = targets.find((one) => warm.filter((held) => held.key === one.key).length < one.count)
        if (!target) break
        const id = newId('mch')
        const guest = await driverOf(target.template ? 'container' : defaultRuntime).boot({
          distro: target.template?.distro ?? 'debian',
          memoryMiB: limits.defaultMemoryMiB,
          cpus: 1,
          network: DEFAULT_NETWORK,
          onDenied: network.attach(id, DEFAULT_NETWORK, null),
          ...(target.template ? { template: target.template.source } : {}),
        })
        await ready(guest)
        if (closed || free() === 0) {
          dropWarm({ id, guest })
          break
        }
        warm.push({ id, guest, key: target.key })
        // One that ends while it waits leaves the set (and never reaches ended(): it has no record)
        void guest.exited.then(() => {
          const index = warm.findIndex((one) => one.guest === guest)
          if (index >= 0) warm.splice(index, 1)
        })
      }
    } catch (error) {
      console.error(`A warm machine did not boot: ${(error as Error).message}. Trying again in a minute.`)
      setTimeout(() => void refill(), 60_000).unref?.()
    } finally {
      warming = false
      if (refillAgain && !closed) {
        refillAgain = false
        void refill()
      }
    }
  }

  const boot = async (
    spec: MachineSpec,
    taken?: { id: string; guest: Guest; claimed: boolean },
  ): Promise<MachineRow> => {
    if (spec.snapshot && spec.runtime && spec.runtime !== spec.snapshot.runtime)
      throw new ProblemError('bad_request', {
        detail: `This snapshot was saved on ${spec.snapshot.runtime}, so its copies run there: leave runtime out or set it to ${spec.snapshot.runtime}.`,
      })
    const driver = driverOf(
      spec.snapshot?.runtime ??
        spec.runtime ??
        (spec.template ? (spec.template.runtime ?? templateRuntime() ?? defaultRuntime) : defaultRuntime),
    )
    if (spec.template?.runtime && spec.template.runtime !== driver.capabilities.runtime)
      throw new ProblemError('conflict', {
        detail: `Template "${spec.template.name}" was built for ${spec.template.runtime} machines, so its machines run there: leave runtime out or set it to ${spec.template.runtime}, or make a ${driver.capabilities.runtime} template.`,
      })
    if (spec.template && !driver.capabilities.templates)
      throw new ProblemError('conflict', {
        detail: `A ${driver.capabilities.runtime} machine can’t start from a template: leave runtime out, or make it container.`,
      })
    const distro = spec.snapshot?.distro ?? spec.template?.distro ?? spec.distro ?? 'debian'
    if (!spec.template && !driver.distros.includes(distro))
      throw new ProblemError('bad_request', {
        detail: `No distro "${distro}". Pick one of: ${driver.distros.join(', ')}.`,
      })
    // A wasm template is a snapshot of a machine its size: its machines are that size
    const memoryMiB =
      spec.snapshot?.memoryMiB ?? spec.template?.source.memoryMiB ?? spec.memoryMiB ?? limits.defaultMemoryMiB
    const diskMiB = spec.diskMiB ?? limits.defaultDiskMiB
    if (diskMiB > limits.maxDiskMiB)
      throw new ProblemError('bad_request', {
        detail: `diskMiB ${diskMiB} is more than this server gives a machine (${limits.maxDiskMiB}).`,
      })
    if (memoryMiB > limits.maxMemoryMiB)
      throw new ProblemError('bad_request', {
        detail: `memoryMiB ${memoryMiB} is more than this server gives a machine (${limits.maxMemoryMiB}).`,
      })
    if (spec.name) {
      const existing = await repo.liveNamed(spec.name)
      if (existing) throw nameTaken(spec.name, existing.id)
    }
    const policy = spec.network ?? DEFAULT_NETWORK
    // A copy has the network device its snapshot had (unkernel can't add or drop one): it must match
    if (spec.snapshot && spec.snapshot.networked !== (policy.mode !== 'off'))
      throw new ProblemError('bad_request', {
        detail: spec.snapshot.networked
          ? 'This snapshot was saved with a network, so its copies need one: use network mode open or allowlist (allowlist with no rules reaches nothing).'
          : 'This snapshot was saved with network mode off, so its copies have no network device: leave network as off.',
      })
    const at = now()
    const row: MachineRow = {
      id: taken?.id ?? newId('mch'),
      name: spec.name ?? null,
      labels: JSON.stringify(spec.labels ?? {}),
      status: 'booting',
      distro,
      memoryMiB,
      cpus: spec.snapshot?.cpus ?? spec.cpus ?? 1,
      fromSnapshot: spec.snapshot?.id ?? null,
      forkedFrom: spec.forkedFrom ?? null,
      owner: spec.owner ?? null,
      network: JSON.stringify(policy),
      runtime: driver.capabilities.runtime,
      handle: null,
      diskMiB,
      template: spec.template?.name ?? null,
      ttlMinutes: spec.ttlMinutes ?? limits.defaultTtlMinutes,
      createdAt: at,
      lastActiveAt: at,
      endedAt: null,
      stopReason: null,
      endReason: null,
    }
    // Two made at once with one name: the database's unique index refuses the second
    await repo.insert(row).catch(async (error: Error) => {
      const existing = spec.name ? await repo.liveNamed(spec.name) : undefined
      if (existing) throw nameTaken(spec.name!, existing.id)
      throw error
    })
    owners.set(row.id, row.owner)
    if (taken) taken.claimed = true
    await emit('machine.created', row.id, { name: row.name, fromSnapshot: row.fromSnapshot })
    const warmGuest = taken && (await takeWarm(row, taken.guest, policy, memoryMiB))
    let guest: Guest
    try {
      guest =
        warmGuest ||
        (await inTime(
          driver.boot({
            distro,
            memoryMiB,
            cpus: row.cpus,
            snapshot: spec.snapshot?.bytes,
            network: policy,
            onDenied: network.attach(row.id, policy, row.owner),
            ...(spec.template ? { template: spec.template.source } : {}),
          }),
          limits.bootMs,
        ))
      // The guest answers exec only once its user space runs: wait for that before calling it running
      if (!warmGuest) await ready(guest)
    } catch (error) {
      await ended(row.id, 'lost', 'boot_failed', `it did not boot: ${(error as Error).message}`)
      throw new ProblemError('unavailable', {
        detail: `The machine did not boot: ${(error as Error).message}. Try again.`,
        headers: { 'retry-after': '5' },
      })
    }
    track(row.id, guest)
    await repo.update(row.id, { status: 'running', handle: guest.handle ?? null })
    await emit('machine.running', row.id)
    return { ...row, status: 'running', handle: guest.handle ?? null }
  }

  /**
   * A warm guest becomes this machine: its owner and rules are registered, and rules other than the default applied
   * live. When they can't be, the guest is dropped and the machine boots as usual (undefined).
   */
  const takeWarm = async (row: MachineRow, guest: Guest, policy: NetworkPolicy, memoryMiB: number) => {
    network.attach(row.id, policy, row.owner)
    try {
      // Taken at another size (a deployment's build): resized before anything runs on it
      if (memoryMiB !== limits.defaultMemoryMiB) {
        if (!guest.setMemory) throw new Error('its runtime can’t resize a running machine')
        await guest.setMemory(memoryMiB)
      }
      if (!samePolicy(policy, DEFAULT_NETWORK)) await guest.setNetwork!(policy)
      return guest
    } catch {
      dropWarm({ id: row.id, guest })
      network.attach(row.id, policy, row.owner)
      return undefined
    }
  }

  /** A running guest becomes the machine's: its console is kept, and an end it didn't ask for is told. */
  const track = (id: string, guest: Guest) => {
    live.set(id, guest)
    const path = consolePath(id)
    const file = path ? nodeLogFile(path) : undefined
    const consoleLog = createLog({ ringBytes: 256 * 1024, file, fileCapBytes: 10 * 1024 * 1024 })
    consoles.set(id, { log: consoleLog, close: () => file?.close() })
    guest.onOutput((bytes) => {
      if (!consoleLog.ended) consoleLog.append(bytes)
    })
    void guest.exited.then(({ kind, reason }) => {
      if (live.get(id) !== guest || stopping.has(id)) return
      void ended(id, 'lost', 'crashed', `the machine ended on its own (${kind}${reason ? `: ${reason}` : ''})`)
    })
  }

  /**
   * Copies a running machine `count` times: one RAM image, then every copy boots from it at once. Slots are held for
   * all of them first (or none: a 429 says how many fit); after that each copy works or fails on its own.
   */
  const fork = async (id: string, spec: ForkSpec): Promise<{ source: MachineRow; forks: ForkSlot[] }> => {
    await guestOf(id)
    const source = (await repo.get(id))!
    capable(source, 'fork')
    const release = reserve(spec.count)
    const began = performance.now()
    let bytes: Uint8Array
    try {
      bytes = await save(id, 'fork')
    } catch (error) {
      for (let slot = 0; slot < spec.count; slot++) release()
      throw error
    }
    const savedMs = Math.round(performance.now() - began)
    const bootMs: number[] = []
    const labels = { ...labelsOf(source), ...spec.labels }
    const policy = JSON.parse(source.network) as NetworkPolicy
    const forks = await Promise.all(
      Array.from({ length: spec.count }, async (_, index): Promise<ForkSlot> => {
        const booting = performance.now()
        try {
          const machine = await create(
            {
              ...(spec.name ? { name: `${spec.name}-${index + 1}` } : {}),
              labels,
              ttlMinutes: spec.ttlMinutes ?? source.ttlMinutes,
              snapshot: {
                id: null,
                bytes,
                distro: source.distro,
                memoryMiB: source.memoryMiB,
                cpus: source.cpus,
                networked: policy.mode !== 'off',
                runtime: source.runtime,
              },
              diskMiB: source.diskMiB,
              network: policy,
              forkedFrom: id,
              owner: spec.owner ?? null,
            },
            release,
          )
          bootMs[index] = Math.round(performance.now() - booting)
          return { index, machine }
        } catch (error) {
          return {
            index,
            problem: error instanceof ProblemError ? error : new ProblemError('internal', { detail: String(error) }),
          }
        }
      }),
    )
    // Every copy has booted from the bytes: its driver can let them go (docker: the committed image's tag)
    await driverOf(source.runtime)
      .discard?.(bytes)
      .catch(() => undefined)
    await emit('machine.forked', id, {
      forks: forks.flatMap((slot) => ('machine' in slot ? [slot.machine.id] : [])),
      failed: forks.filter((slot) => 'problem' in slot).length,
      // Where a fork's time went: saving the source once, then each copy's boot from it (they run at once)
      savedMs,
      bootMs,
    })
    return { source, forks }
  }

  /** The running guest of a machine, or a problem that says why there isn't one. Counts as activity unless `use: false`. */
  const guestOf = async (id: string, { use = true }: { use?: boolean } = {}): Promise<Guest> => {
    const guest = live.get(id)
    if (guest) {
      if (!use) return guest
      warned.delete(id)
      if (Date.now() - (lastTouch.get(id) ?? 0) >= TOUCH_EVERY_MS)
        touch(id).catch((error: Error) => console.error(`machine ${id}: its use was not recorded: ${error.message}`))
      return guest
    }
    const row = await repo.get(id)
    if (!row)
      throw new ProblemError('not_found', {
        detail: `No machine ${id}. GET /api/v1/machines lists them; POST /api/v1/machines makes one.`,
      })
    throw new ProblemError('gone', {
      detail: `Machine ${id} is ${row.status}${row.endReason ? `: ${row.endReason}` : ''}. Its files are gone with it; make a new one (POST /api/v1/machines).`,
    })
  }

  /** Records a use: the idle clock starts again. Drizzle runs an update only when awaited, so this awaits it. */
  const touch = async (id: string) => {
    warned.delete(id)
    lastTouch.set(id, Date.now())
    await repo.update(id, { lastActiveAt: now() })
  }

  /** Powers a machine off: a clean poweroff, then a hard stop if it doesn't go within a few seconds. */
  const stop = async (id: string, stopReason: StopReason, reason: string) => {
    const inFlight = stopping.get(id)
    if (inFlight) return inFlight
    const guest = live.get(id)
    if (!guest) return
    const done = (async () => {
      // Its commands end with this reason before the poweroff kills them, rather than as killed by a signal
      await emit('machine.stopping', id, { stopReason, endReason: reason })
      await Promise.race([
        guest.exec('poweroff', [], { user: 'root' }).catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, POWEROFF_GRACE_MS)),
      ])
      await Promise.race([guest.exited, new Promise((resolve) => setTimeout(resolve, POWEROFF_GRACE_MS))])
      guest.stop()
      await ended(id, 'stopped', stopReason, reason)
    })().finally(() => stopping.delete(id))
    stopping.set(id, done)
    return done
  }

  /**
   * Machines idle past their time stop, so a forgotten one doesn't hold the box; one about to is warned on the feed
   * first. Old events are pruned now and then.
   */
  const reap = async () => {
    for (const id of live.keys()) {
      if (busy(id)) {
        if (Date.now() - (lastTouch.get(id) ?? 0) >= TOUCH_EVERY_MS) await touch(id)
        continue
      }
      const row = await repo.get(id)
      if (!row) continue
      const { expiresAt, warnAt } = expiryOf(row)
      if (Date.now() > expiresAt) await stop(id, 'idle', `idle for ${row.ttlMinutes} minutes`)
      else if (Date.now() > warnAt && !warned.has(id)) {
        warned.add(id)
        await emit('machine.expiring', id, {
          expiresAt: new Date(expiresAt).toISOString(),
          ttlMinutes: row.ttlMinutes,
          keepAlive: `PATCH /api/v1/machines/${id} {"ttlMinutes": …}, or any call on it (a running command keeps it too)`,
        })
      }
    }
    if (++reaps % PRUNE_EVERY_REAPS === 0) await events.prune()
  }
  const reaper = setInterval(() => void reap(), REAP_EVERY_MS)
  reaper.unref()

  /**
   * Holds each machine to its `diskMiB` where its driver can tell what it wrote: near the limit it is warned on the
   * feed (`machine.disk_low`), past it it is stopped (`disk_full`), so one machine can't fill its engine's disk.
   */
  const checkDisks = async () => {
    for (const driver of drivers) {
      if (!driver.usage) continue
      const used = await driver.usage().catch(() => undefined)
      if (!used) continue
      for (const [id, guest] of live) {
        const bytes = guest.handle === undefined ? undefined : used[guest.handle]
        if (bytes === undefined) continue
        diskUse.set(id, bytes)
        const row = await repo.get(id)
        if (!row) continue
        const limit = row.diskMiB * MIB
        if (bytes > limit)
          await stop(
            id,
            'disk_full',
            `it wrote ${Math.round(bytes / MIB)} MiB to its disk, past its ${row.diskMiB} MiB`,
          )
        else if (bytes > limit * DISK_WARN_AT && !diskWarned.has(id)) {
          diskWarned.add(id)
          await emit('machine.disk_low', id, {
            usedBytes: bytes,
            limitBytes: limit,
            fix: `delete what it no longer needs (it stops at ${row.diskMiB} MiB), or move the work to a machine made with a larger diskMiB`,
          })
        }
      }
    }
  }
  const diskChecker = setInterval(() => void checkDisks(), DISK_EVERY_MS)
  diskChecker.unref()

  /** What a crash or restart left marked live: its guests died with the old process. */
  /**
   * After a restart: each machine still marked live is adopted again where its driver can (a container outlives the
   * API), or marked lost. Then each driver ends what nobody adopted. Its commands that were running are lost either
   * way: their output went with the old process.
   */
  const recover = async () => {
    const adopted = new Map<Driver, string[]>(drivers.map((driver) => [driver, []]))
    for (const row of await repo.live()) {
      owners.set(row.id, row.owner)
      const driver = byRuntime.get(row.runtime)
      const policy = JSON.parse(row.network) as NetworkPolicy
      const guest =
        driver?.adopt && row.handle && row.status === 'running'
          ? await driver
              .adopt(row.handle, { network: policy, onDenied: network.attach(row.id, policy, row.owner) })
              .catch(() => undefined)
          : undefined
      if (!guest) {
        await ended(row.id, 'lost', 'server_restart', 'the server restarted')
        continue
      }
      track(row.id, guest)
      adopted.get(driver!)!.push(row.handle!)
      await repo.update(row.id, { lastActiveAt: now() })
      await emit('machine.adopted', row.id, { runtime: row.runtime })
    }
    const sweeps = drivers.map((driver) =>
      driver
        .sweep?.(adopted.get(driver)!)
        .catch((error: Error) =>
          console.error(`${driver.name} could not clear what an earlier run left: ${error.message}`),
        ),
    )
    // Warm machines boot only once the sweeps are done, which would take them for leftovers
    void Promise.all(sweeps).then(() => refill())
  }

  const pool = {
    create,
    fork,
    reserve,
    free,
    guestOf,
    touch,
    stop,
    recover,
    reap,
    /** Machines this says are busy never stop idle; the commands runner says which have a command running. */
    keepAliveWhile: (check: (id: string) => boolean) => {
      busy = check
    },
    isLive: (id: string) => live.has(id),
    /** A machine's console log: live while it runs, from its file afterwards. */
    consoleOf: (id: string): Log | undefined => {
      const open = consoles.get(id)
      if (open) return open.log
      const path = consolePath(id)
      return path && existsSync(path) ? storedLog(nodeLogFileReader(path)) : undefined
    },
    /** What the machine is doing right now (two quick reads the first time, for its rates). */
    statsOf: async (id: string) => {
      const guest = await guestOf(id)
      if (!readers.has(id))
        readers.set(
          id,
          statsReader((file, args, opts) => guest.exec(file, args, opts)),
        )
      const cgroupNow = async () => parseCgroup((await guest.exec('/bin/sh', ['-c', CGROUP_SH])).stdout)
      // A first read samples before the stats settle too, so even it has a CPU share
      if (!cgroups.has(id)) cgroups.set(id, await cgroupNow())
      const stats = await readers.get(id)!()
      // In a container /proc is the host's: its cgroup says what the machine has
      const sample = await cgroupNow()
      const own = contained(stats, sample, cgroups.get(id))
      cgroups.set(id, sample)
      const row = (await repo.get(id))!
      const used = diskUse.get(id)
      return used === undefined
        ? own
        : {
            ...own,
            disks: [
              {
                mount: '/',
                sizeBytes: row.diskMiB * MIB,
                usedBytes: used,
                availableBytes: Math.max(0, row.diskMiB * MIB - used),
              },
            ],
          }
    },
    /** What a machine has written to its disk, as last checked (null where its runtime can't tell, or not yet). */
    diskOf: (id: string) => diskUse.get(id) ?? null,
    checkDisks,
    /** New network rules for a running machine, from its next connection. */
    setNetwork: async (id: string, policy: NetworkPolicy) => {
      const guest = await guestOf(id)
      if (!guest.setNetwork)
        throw new ProblemError('conflict', {
          detail:
            'This machine’s runtime can’t change its network rules while it runs: make a new machine with the rules you want.',
        })
      await guest.setNetwork(policy)
      network.set(id, policy)
    },
    row: (id: string) => repo.get(id),
    /** The running machine with this name, if one has it. */
    named: (name: string) => repo.liveNamed(name),
    running: () => live.size,
    limits,
    save,
    /** What a runtime's machines can do; one this server no longer runs (a record from before) can do nothing. */
    /** The runtime that builds and runs templates here, if any. */
    templateRuntime,
    /** A template was built again or deleted: its warm machines go, and the set fills from its current build. */
    templateChanged: (name: string) => {
      for (const stale of warm.filter((one) => one.key.startsWith(`${name}@`))) {
        warm.splice(warm.indexOf(stale), 1)
        dropWarm(stale)
      }
      void refill()
    },
    /** Builds a template on a runtime (the first that has templates, unless named), and says which distro it runs. */
    buildTemplate: async (source: TemplateSource, runtime = templateRuntime()) => {
      if (!runtime || !driverOf(runtime).template)
        throw new Error(`no ${runtime ?? ''} runtime here starts machines from templates`)
      return driverOf(runtime).template!(source)
    },
    capabilitiesOf: (runtime: Runtime): Capabilities =>
      byRuntime.get(runtime)?.capabilities ?? {
        runtime,
        fork: 'none',
        snapshots: 'none',
        liveNetwork: false,
        console: false,
        egress: 'packets',
        diskQuota: false,
        templates: false,
        arch: 'unknown',
        kernel: 'shared',
        fuse: false,
      },
    /** Saved bytes nothing will boot from again. */
    discard: async (runtime: Runtime, bytes: Uint8Array) => {
      await byRuntime.get(runtime)?.discard?.(bytes)
    },
    runtimes: () => [...byRuntime.keys()],
    events,
    network,
    /**
     * Stops every machine, or with `keepAdoptable` leaves running the ones whose driver adopts them after a restart
     * (they stay marked running, and the next start takes them back).
     */
    stopAll: async (reason: string, { keepAdoptable = false } = {}) => {
      clearInterval(reaper)
      clearInterval(diskChecker)
      closed = true
      for (const one of warm.splice(0)) dropWarm(one)
      const stays = async (id: string) => keepAdoptable && Boolean(driverOf((await repo.get(id))!.runtime).adopt)
      await Promise.all([...live.keys()].map(async (id) => (await stays(id)) || stop(id, 'server_shutdown', reason)))
      await Promise.all(drivers.map((driver) => driver.stop()))
    },
  }
  pools.add(pool)
  return pool
}

export type MachinePool = ReturnType<typeof createPool>

/** A boot that hangs (a Docker engine that stopped answering) gives its slot back; a guest that comes late is stopped. */
const inTime = async (booting: Promise<Guest>, limitMs: number) => {
  let timer: NodeJS.Timeout | undefined
  let late = false
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      late = true
      reject(new Error(`it took more than ${limitMs / 1000} s`))
    }, limitMs)
  })
  booting.then(
    (guest) => late && guest.stop(),
    () => undefined,
  )
  return Promise.race([booting, limit]).finally(() => clearTimeout(timer))
}

/** Waits for the guest to answer an exec: its user space is up and its command channel listens. */
const ready = async (guest: Guest) => {
  for (let attempt = 0; ; attempt++) {
    try {
      await guest.exec('true')
      return
    } catch (error) {
      if (attempt >= 60) throw error
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
}

/** Two network policies are the same rules. */
const samePolicy = (a: NetworkPolicy, b: NetworkPolicy) => JSON.stringify(a) === JSON.stringify(b)
