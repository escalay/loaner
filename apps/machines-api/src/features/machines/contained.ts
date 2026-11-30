/**
 * A container's own numbers. Inside one, /proc shows the host (its CPUs, memory, uptime and load), so stats read
 * from it say a 1 GiB machine has the host's 42. Its cgroup v2 files say what the machine really has; where they set
 * no limit (a wasm machine, which is its own kernel), the /proc numbers stand.
 */
import type { MachineStats } from '@unkernel-agent/machine'

/** Prints, one per line: memory.max, memory.current, cpu.max, cpu.stat's usage_usec, memory.stat's inactive_file,
 * pids.current, the host's uptime and when PID 1 started (clock ticks). A file it can't read prints an empty line. */
export const CGROUP_SH = [
  'c=/sys/fs/cgroup',
  'r() { v=; read -r v 2>/dev/null <"$1"; printf "%s\\n" "$v"; }',
  'r $c/memory.max; r $c/memory.current; r $c/cpu.max',
  'u=; while read -r k v; do [ "$k" = usage_usec ] && u=$v; done 2>/dev/null <$c/cpu.stat; echo "$u"',
  'f=; while read -r k v; do [ "$k" = inactive_file ] && f=$v; done 2>/dev/null <$c/memory.stat; echo "$f"',
  'r $c/pids.current',
  'up=; read -r up _ 2>/dev/null </proc/uptime; echo "$up"',
  's=; read -r s 2>/dev/null </proc/1/stat; set -- ${s##*) }; echo "${20}"',
].join('\n')

export interface CgroupSample {
  memoryMax: number | null
  memoryCurrent: number | null
  /** CPUs the quota allows (cpu.max quota / period), or null with no quota. */
  cpus: number | null
  usageMicros: number | null
  inactiveFile: number | null
  tasks: number | null
  hostUptime: number | null
  startedTicks: number | null
  at: number
}

const number = (text: string | undefined) => (text && /^\d+(\.\d+)?$/.test(text) ? Number(text) : null)

export const parseCgroup = (text: string, at = Date.now()): CgroupSample => {
  const [memoryMax, memoryCurrent, cpuMax, usage, inactive, tasks, uptime, started] = text.split('\n')
  const [quota, period] = (cpuMax ?? '').split(' ')
  return {
    memoryMax: number(memoryMax),
    memoryCurrent: number(memoryCurrent),
    cpus: number(quota) && number(period) ? number(quota)! / number(period)! : null,
    usageMicros: number(usage),
    inactiveFile: number(inactive),
    tasks: number(tasks),
    hostUptime: number(uptime),
    startedTicks: number(started),
    at,
  }
}

/** Clock ticks per second: Linux reports process start times in USER_HZ, 100 on every architecture we run. */
const TICKS = 100

/** The stats with the container's own limits put in, when its cgroup has any; `previous` gives the CPU share. */
export const contained = (stats: MachineStats, now: CgroupSample, previous?: CgroupSample): MachineStats => {
  if (now.memoryMax === null && now.cpus === null) return stats
  const cpus = now.cpus ?? stats.cpu.count
  const seconds = previous ? (now.at - previous.at) / 1000 : 0
  const busy =
    previous && seconds > 0 && now.usageMicros !== null && previous.usageMicros !== null
      ? Math.min(1, Math.max(0, (now.usageMicros - previous.usageMicros) / 1e6 / seconds / cpus))
      : null
  const used = now.memoryCurrent === null ? null : Math.max(0, now.memoryCurrent - (now.inactiveFile ?? 0))
  return {
    ...stats,
    uptimeSeconds:
      now.hostUptime !== null && now.startedTicks !== null
        ? Math.max(0, Math.round(now.hostUptime - now.startedTicks / TICKS))
        : stats.uptimeSeconds,
    cpu: { ...stats.cpu, busy, perCpu: null, count: cpus, load: null, tasks: now.tasks ?? stats.cpu.tasks },
    memory:
      now.memoryMax !== null && used !== null
        ? {
            totalBytes: now.memoryMax,
            usedBytes: used,
            availableBytes: Math.max(0, now.memoryMax - used),
            cachedBytes: now.inactiveFile ?? 0,
          }
        : stats.memory,
  }
}
