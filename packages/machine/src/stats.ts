import { DF_EVERY, derive, parseSample, STATS_SH, type DfRow, type Raw } from './guest-stats.js'
import type { Exec } from './machine.js'

/** What a machine is doing right now, in plain units: shares are 0 to 1, sizes bytes, rates bytes per second. */
export interface MachineStats {
  at: string
  uptimeSeconds: number | null
  kernel: string
  cpu: {
    /** Share of all CPUs busy since the last read (null on a machine's very first read). */
    busy: number | null
    perCpu: number[] | null
    count: number
    load: { one: number; five: number; fifteen: number } | null
    tasks: number | null
  }
  memory: { totalBytes: number; usedBytes: number; availableBytes: number; cachedBytes: number } | null
  disks: Array<{ mount: string; sizeBytes: number; usedBytes: number; availableBytes: number }>
  network: { rxBytesPerSecond: number | null; txBytesPerSecond: number | null; rxBytes: number; txBytes: number }
  /** Every user process, the busiest first; `cpu` is its share of one CPU (so up to `cpu.count`). */
  processes: Array<{ pid: number; command: string; cpu: number | null; memoryBytes: number }>
}

/** Older than this, a previous read gives no honest rate: read twice instead. */
const STALE_MS = 60_000

const summarize = (raw: Raw, derived: ReturnType<typeof derive>, disks: DfRow[]): MachineStats => {
  const mem = raw.mem
  const net = raw.net.filter((n) => n.name !== 'lo').reduce((sum, n) => ({ rx: sum.rx + n.rx, tx: sum.tx + n.tx }), { rx: 0, tx: 0 })
  return {
    at: new Date().toISOString(),
    uptimeSeconds: raw.uptime === null ? null : Math.round(raw.uptime),
    kernel: raw.release,
    cpu: {
      busy: derived.cpu,
      perCpu: derived.cpus,
      count: Math.max(1, raw.stat?.cpus.length ?? 1),
      load: raw.load ? { one: raw.load.one, five: raw.load.five, fifteen: raw.load.fifteen } : null,
      tasks: raw.load?.tasks ?? null,
    },
    memory: mem ? { totalBytes: mem.total, usedBytes: mem.total - mem.available, availableBytes: mem.available, cachedBytes: mem.cached } : null,
    disks: disks.map((d) => ({ mount: d.mount, sizeBytes: d.size, usedBytes: d.used, availableBytes: d.avail })),
    network: { rxBytesPerSecond: derived.rx, txBytesPerSecond: derived.tx, rxBytes: net.rx, txBytes: net.tx },
    processes: derived.procs.map((p) => ({ pid: p.pid, command: p.comm, cpu: p.cpu, memoryBytes: p.rss })),
  }
}

/**
 * Reads a machine's stats through its exec: unkernel's own snippet (shell builtins only, so it barely disturbs the
 * guest). Rates and CPU shares need two reads, so a first or stale read waits `settleMs` and reads again.
 */
export const statsReader = (exec: Exec) => {
  let last: { raw: Raw; at: number } | null = null
  let disks: DfRow[] = []
  let reads = 0

  const read = async () => {
    const withDf = reads++ % DF_EVERY === 0
    const r = await exec('/bin/sh', ['-c', STATS_SH, 'sh', withDf ? 'df' : '', ''])
    const raw = parseSample(r.stdout)
    if (raw.df) disks = raw.df
    return raw
  }

  return async ({ settleMs = 1_000 }: { settleMs?: number } = {}): Promise<MachineStats> => {
    if (!last || Date.now() - last.at > STALE_MS) {
      last = { raw: await read(), at: Date.now() }
      await new Promise((resolve) => setTimeout(resolve, settleMs))
    }
    const raw = await read()
    const at = Date.now()
    const derived = derive(last.raw, raw, (at - last.at) / 1000)
    last = { raw, at }
    return summarize(raw, derived, disks)
  }
}

/** One line for a person or a model: "CPU 76% · 359 MiB of 1.9 GiB · top dpkg-deb 262%". */
export const statsLine = (s: MachineStats) => {
  const pct = (n: number | null) => (n === null ? '?' : `${Math.round(n * 100)}%`)
  const size = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GiB` : `${Math.round(b / 1024 ** 2)} MiB`)
  const top = s.processes.find((p) => (p.cpu ?? 0) > 0.02)
  return [
    `CPU ${pct(s.cpu.busy)}`,
    s.memory ? `${size(s.memory.usedBytes)} of ${size(s.memory.totalBytes)}` : null,
    top ? `top ${top.command} ${pct(top.cpu)}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}
