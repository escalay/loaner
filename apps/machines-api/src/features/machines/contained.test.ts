import type { MachineStats } from '@unkernel-agent/machine'
import { describe, expect, it } from 'vitest'
import { contained, parseCgroup } from './contained.js'

/** What /proc said inside a 512 MiB, 2-CPU container on a 16-CPU, 42 GB host. */
const host: MachineStats = {
  at: '2026-11-30T05:51:30.620Z',
  uptimeSeconds: 2_382_003,
  kernel: '7.2.9',
  cpu: {
    busy: 0.01,
    perCpu: Array(16).fill(0.01),
    count: 16,
    load: { one: 1.5, five: 0.8, fifteen: 0.9 },
    tasks: 1698,
  },
  memory: { totalBytes: 42_059_165_696, usedBytes: 6_949_502_976, availableBytes: 35_109_662_720, cachedBytes: 1 },
  disks: [],
  network: { rxBytesPerSecond: 0, txBytesPerSecond: 0, rxBytes: 0, txBytes: 0 },
  processes: [],
}

describe('a container’s own stats', () => {
  it('reports its memory, CPUs, tasks and uptime instead of the host’s', () => {
    const before = parseCgroup('536870912\n100000000\n200000 100000\n5000000\n20000000\n12\n2382003.5\n238197000\n', 0)
    const now = parseCgroup('536870912\n120000000\n200000 100000\n6000000\n20000000\n14\n2382005.5\n238197000\n', 2_000)
    const stats = contained(host, now, before)
    expect(stats.memory).toEqual({
      totalBytes: 536_870_912,
      usedBytes: 100_000_000,
      availableBytes: 436_870_912,
      cachedBytes: 20_000_000,
    })
    // One CPU-second over two seconds of two CPUs: a quarter busy
    expect(stats.cpu).toMatchObject({ count: 2, busy: 0.25, perCpu: null, load: null, tasks: 14 })
    expect(stats.uptimeSeconds).toBe(36)
  })

  it('leaves a machine with no limits as /proc says (a wasm kernel)', () => {
    expect(contained(host, parseCgroup('max\n\nmax 100000\n\n\n\n\n\n'))).toBe(host)
    expect(contained(host, parseCgroup('\n\n\n\n\n\n\n\n'))).toBe(host)
  })

  it('has no CPU share on its first read', () => {
    expect(contained(host, parseCgroup('536870912\n1\n100000 100000\n5\n0\n1\n10\n100\n')).cpu.busy).toBeNull()
  })
})
