import { describe, expect, it } from 'vitest'
import { statsLine, statsReader } from './stats.js'

/** What unkernel's snippet prints, at two moments one second apart. */
const sample = (cpuBusy: number, cpuIdle: number, dpkgTicks: number, rx: number) =>
  [
    '@stat',
    `cpu  ${cpuBusy} 0 0 ${cpuIdle} 0 0 0 0 0 0`,
    `cpu0 ${cpuBusy / 2} 0 0 ${cpuIdle / 2} 0 0 0 0 0 0`,
    `cpu1 ${cpuBusy / 2} 0 0 ${cpuIdle / 2} 0 0 0 0 0 0`,
    'ctxt 1000',
    '@mem',
    'MemTotal:        2000000 kB',
    'MemFree:         1000000 kB',
    'MemAvailable:    1600000 kB',
    'Cached:           360000 kB',
    '@load',
    '0.49 0.11 0.05 2/90 600',
    '@up',
    '2730.5 5000.0',
    '@net',
    'Inter-|   Receive                                                |  Transmit',
    ' face |bytes    packets errs drop fifo frame compressed multicast|bytes',
    `  eth0: ${rx} 10 0 0 0 0 0 0 150000 5 0 0 0 0 0 0`,
    '    lo: 999 1 0 0 0 0 0 0 999 1 0 0 0 0 0 0',
    '@rel',
    '7.3.4+',
    '@ps',
    `926 ${dpkgTicks} 37000 dpkg-deb`,
    '179 10 900 bash',
    '@df',
    'Filesystem 1024-blocks Used Available Capacity Mounted on',
    'overlay 4000000 160000 3840000 4% /',
  ].join('\n')

describe('statsReader', () => {
  it('reads twice on first use and reports shares, rates and the busiest process first', async () => {
    // One second: 1000 jiffies over two CPUs, 760 of them busy; dpkg-deb took 1500 ticks of one CPU's 500
    const outputs = [sample(100, 900, 100, 1_000_000), sample(860, 1140, 1600, 3_000_000)]
    const read = statsReader(async () => ({ stdout: outputs.shift()!, stderr: '', exitCode: 0 }))
    const stats = await read({ settleMs: 0 })
    expect(stats.cpu).toMatchObject({ count: 2, tasks: 90, load: { one: 0.49, five: 0.11, fifteen: 0.05 } })
    expect(stats.cpu.busy).toBeCloseTo(0.76, 2)
    expect(stats.memory).toMatchObject({ totalBytes: 2_048_000_000, usedBytes: 409_600_000 })
    expect(stats.disks[0]).toMatchObject({ mount: '/', usedBytes: 163_840_000 })
    expect(stats.network.rxBytes).toBe(3_000_000)
    expect(stats.processes[0]).toMatchObject({ pid: 926, command: 'dpkg-deb' })
    expect(stats.processes[0]!.cpu!).toBeGreaterThan(1)
    expect(stats.kernel).toBe('7.3.4+')
    expect(statsLine(stats)).toMatch(/^CPU 76% · \d+ MiB of 1\.9 GiB · top dpkg-deb \d+%$/)
  })
})
