/**
 * The live machines: each a kernel in a worker thread of this process. The pool boots and restores them, keeps them
 * within the box's limits, stops the ones left idle, and says why each one ended. Its rows in the database outlive
 * the process; its kernels don't, so a restart marks every machine it finds still "live" as lost.
 */
import { newId, ProblemError } from '../../kit/index.js'
import type { Kernel, KernelHost } from './kernel.js'
import type { MachinesRepo } from './repo.js'
import type { MachineRow } from './schema.js'

export interface PoolLimits {
  /** Machines running at once (default 8). */
  maxMachines: number
  /** Guest memory a machine gets unless it asks (default 1024 MiB), and the most it may ask for. */
  defaultMemoryMiB: number
  maxMemoryMiB: number
  /** Minutes a machine may sit idle before it is stopped, unless it asks (default 120). */
  defaultTtlMinutes: number
}

export const DEFAULT_LIMITS: PoolLimits = {
  maxMachines: 8,
  defaultMemoryMiB: 1024,
  maxMemoryMiB: 4096,
  defaultTtlMinutes: 120,
}

export interface MachineSpec {
  name?: string
  distro?: string
  memoryMiB?: number
  cpus?: number
  ttlMinutes?: number
  /** Resume this saved machine instead of booting: its distro, memory and CPUs come with it. */
  snapshot?: { id: string; bytes: Uint8Array; distro: string; memoryMiB: number; cpus: number }
}

type Stopped = (machineId: string, reason: string) => void

const POWEROFF_GRACE_MS = 5_000
const REAP_EVERY_MS = 30_000

/** Every pool made in this process, so a test run (or a shutdown) can stop them all. */
const pools = new Set<{ stopAll(reason: string): Promise<void> }>()
export const stopAllMachines = async (reason = 'the server is shutting down') => {
  await Promise.all([...pools].map((pool) => pool.stopAll(reason)))
}

export const createPool = (host: KernelHost, repo: MachinesRepo, limits: PoolLimits = DEFAULT_LIMITS) => {
  const live = new Map<string, Kernel>()
  const stopping = new Set<string>()
  const listeners = new Set<Stopped>()
  const now = () => new Date().toISOString()

  const tell = (id: string, reason: string) => {
    for (const listener of listeners) listener(id, reason)
  }
  /** Records how a machine ended; `told` when its listeners already heard (a stop tells them before the poweroff). */
  const ended = async (id: string, status: 'stopped' | 'lost', reason: string, told = false) => {
    live.delete(id)
    await repo.update(id, { status, endedAt: now(), endReason: reason })
    if (!told) tell(id, reason)
  }

  const create = async (spec: MachineSpec): Promise<MachineRow> => {
    if (live.size >= limits.maxMachines)
      throw new ProblemError('too_many_requests', {
        detail: `${live.size} machines are running, the most this server runs at once. Delete one you are done with (DELETE /api/v1/machines/{id}; GET /api/v1/machines?status=running lists them), or wait for an idle one to stop.`,
        headers: { 'retry-after': '60' },
      })
    const distro = spec.snapshot?.distro ?? spec.distro ?? 'debian'
    if (!host.distros.includes(distro))
      throw new ProblemError('bad_request', {
        detail: `No distro "${distro}". Pick one of: ${host.distros.join(', ')}.`,
      })
    const memoryMiB = spec.snapshot?.memoryMiB ?? spec.memoryMiB ?? limits.defaultMemoryMiB
    if (memoryMiB > limits.maxMemoryMiB)
      throw new ProblemError('bad_request', {
        detail: `memoryMiB ${memoryMiB} is more than this server gives a machine (${limits.maxMemoryMiB}).`,
      })
    const at = now()
    const row: MachineRow = {
      id: newId('mch'),
      name: spec.name ?? null,
      status: 'booting',
      distro,
      memoryMiB,
      cpus: spec.snapshot?.cpus ?? spec.cpus ?? 1,
      fromSnapshot: spec.snapshot?.id ?? null,
      ttlMinutes: spec.ttlMinutes ?? limits.defaultTtlMinutes,
      createdAt: at,
      lastActiveAt: at,
      endedAt: null,
      endReason: null,
    }
    await repo.insert(row)
    let kernel: Kernel
    try {
      kernel = await host.boot({ distro, memoryMiB, cpus: row.cpus, snapshot: spec.snapshot?.bytes })
      // The guest answers exec only once its user space runs: wait for that before calling it running
      await ready(kernel)
    } catch (error) {
      await ended(row.id, 'lost', `it did not boot: ${(error as Error).message}`)
      throw new ProblemError('unavailable', {
        detail: `The machine did not boot: ${(error as Error).message}. Try again.`,
        headers: { 'retry-after': '5' },
      })
    }
    live.set(row.id, kernel)
    void kernel.exited.then(({ kind, reason }) => {
      if (live.get(row.id) !== kernel || stopping.has(row.id)) return
      void ended(row.id, 'lost', `the machine ended on its own (${kind}${reason ? `: ${reason}` : ''})`)
    })
    await repo.update(row.id, { status: 'running' })
    return { ...row, status: 'running' }
  }

  /** The running kernel of a machine, or a problem that says why there isn't one. Counts as activity. */
  const kernelOf = async (id: string): Promise<Kernel> => {
    const kernel = live.get(id)
    if (kernel) {
      void touch(id)
      return kernel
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

  const touch = (id: string) => repo.update(id, { lastActiveAt: now() })

  /** Powers a machine off: a clean poweroff, then a hard stop if it doesn't go within a few seconds. */
  const stop = async (id: string, reason: string, status: 'stopped' | 'lost' = 'stopped') => {
    const kernel = live.get(id)
    if (!kernel || stopping.has(id)) return
    stopping.add(id)
    // Its commands end with this reason before the poweroff kills them, rather than as killed by a signal
    tell(id, reason)
    await Promise.race([
      kernel.exec('poweroff', [], { user: 'root' }).catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, POWEROFF_GRACE_MS)),
    ])
    await Promise.race([kernel.exited, new Promise((resolve) => setTimeout(resolve, POWEROFF_GRACE_MS))])
    kernel.stop()
    await ended(id, status, reason, true)
    stopping.delete(id)
  }

  /** Machines idle past their time stop, so a forgotten one doesn't hold the box. */
  const reap = async () => {
    for (const id of live.keys()) {
      const row = await repo.get(id)
      if (row && Date.now() - Date.parse(row.lastActiveAt) > row.ttlMinutes * 60_000)
        await stop(id, `idle for ${row.ttlMinutes} minutes`)
    }
  }
  const reaper = setInterval(() => void reap(), REAP_EVERY_MS)
  reaper.unref()

  /** What a crash or restart left marked live: its kernels died with the old process. */
  const recover = async () => {
    for (const row of await repo.live()) await ended(row.id, 'lost', 'the server restarted')
  }

  const pool = {
    create,
    kernelOf,
    touch,
    stop,
    recover,
    reap,
    isLive: (id: string) => live.has(id),
    row: (id: string) => repo.get(id),
    running: () => live.size,
    limits,
    host,
    onStopped: (listener: Stopped) => void listeners.add(listener),
    stopAll: async (reason: string) => {
      clearInterval(reaper)
      await Promise.all([...live.keys()].map((id) => stop(id, reason)))
    },
  }
  pools.add(pool)
  return pool
}

export type MachinePool = ReturnType<typeof createPool>

/** Waits for the guest to answer an exec: its user space is up and its command channel listens. */
const ready = async (kernel: Kernel) => {
  for (let attempt = 0; ; attempt++) {
    try {
      await kernel.exec('true')
      return
    } catch (error) {
      if (attempt >= 60) throw error
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
}
