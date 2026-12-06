import { readdirSync, statSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { describeDriver } from '../contract.js'
import type { Guest } from '../index.js'
import { DEFAULT_NETWORK } from '../policy.js'
import { unkernelDriver } from './driver.js'

describeDriver('unkernel', unkernelDriver)

setFlagsFromString('--expose-gc')
const collect = runInNewContext('gc') as () => void

it('keeps no copy of a template’s snapshot for each machine made from it', async () => {
  const templatesDir = mkdtempSync(join(tmpdir(), 'wasm-held-'))
  const driver = unkernelDriver({ templatesDir })
  const template = {
    dockerfile: 'FROM alpine\nRUN head -c 16m /dev/urandom > /opt/blob',
    memoryMiB: 256,
  }
  await driver.template!(template)
  const [file] = readdirSync(templatesDir)
  const snapshotBytes = statSync(join(templatesDir, file!)).size
  const held = () => {
    collect()
    return process.memoryUsage().external
  }
  const before = held()
  const guests: Guest[] = []
  try {
    for (let copy = 0; copy < 3; copy++)
      guests.push(await driver.boot({ template, memoryMiB: 256, cpus: 1, network: DEFAULT_NETWORK } as never))
    // Before: each machine kept the whole snapshot file through its boot options
    expect(held() - before).toBeLessThan(snapshotBytes)
  } finally {
    for (const guest of guests) guest.stop()
    await driver.stop?.()
  }
}, 180_000)

// RSS on macOS keeps freed blocks; Linux (production, CI) returns them at once
it.runIf(process.platform === 'linux')(
  'frees the snapshot inside each machine’s worker once it is loaded',
  async () => {
    const templatesDir = mkdtempSync(join(tmpdir(), 'wasm-worker-'))
    const driver = unkernelDriver({ templatesDir })
    const template = { dockerfile: 'FROM alpine\nRUN head -c 64m /dev/urandom > /opt/blob', memoryMiB: 512 }
    await driver.template!(template)
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5000))
    await settle()
    const before = process.memoryUsage().rss
    const guests: Guest[] = []
    try {
      for (let copy = 0; copy < 3; copy++)
        guests.push(await driver.boot({ template, memoryMiB: 512, cpus: 1, network: DEFAULT_NETWORK } as never))
      await settle()
      // Measured: about 97 MiB a machine; 185 MiB while the worker kept the snapshot (patches/unkernel@*.patch)
      expect((process.memoryUsage().rss - before) / 3 / 1048576).toBeLessThan(140)
    } finally {
      for (const guest of guests) guest.stop()
      await driver.stop?.()
    }
  },
  300_000,
)

const shell = async (guest: Guest, script: string) =>
  (await guest.exec('/bin/sh', ['-c', script], { user: 'root' } as never)) as { exitCode: number; stdout: string }

it('gives a fresh machine an /etc/mtab, so fusermount mounts without a warning', async () => {
  const driver = unkernelDriver()
  const guest = await driver.boot({ distro: 'debian', memoryMiB: 256, cpus: 1, network: { mode: 'off' } } as never)
  try {
    let link = ''
    for (let attempt = 0; attempt < 40 && link !== '/proc/self/mounts'; attempt++) {
      link = (await shell(guest, 'readlink /etc/mtab').catch(() => ({ stdout: '' }))).stdout.trim()
      if (link !== '/proc/self/mounts') await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(link).toBe('/proc/self/mounts')
  } finally {
    guest.stop()
    await driver.stop?.()
  }
}, 60_000)

// Installs bindfs from Debian's mirror (minutes on wasm): run with SLOW_EXAMPLES=1
it.runIf(Boolean(process.env.SLOW_EXAMPLES))(
  'lists a FUSE folder on a machine with two CPUs (unkernel#93: readdir answered ENOMEM)',
  async () => {
    const driver = unkernelDriver()
    const guest = await driver.boot({ distro: 'debian', memoryMiB: 512, cpus: 2, network: DEFAULT_NETWORK } as never)
    try {
      for (let attempt = 0; !(await shell(guest, 'true').catch(() => undefined)); attempt++) {
        if (attempt > 120) throw new Error('the machine never answered')
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      const install = await shell(
        guest,
        'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq bindfs >/dev/null',
      )
      expect(install.exitCode).toBe(0)
      const listed = await shell(
        guest,
        'mkdir -p /src /mnt/fuse && for i in $(seq 1 300); do : > /src/file-$i; done && bindfs /src /mnt/fuse && [ "$(nproc)" = 2 ] && ls /mnt/fuse | wc -l',
      )
      expect(listed).toMatchObject({ exitCode: 0, stdout: '300\n' })
    } finally {
      guest.stop()
      await driver.stop?.()
    }
  },
  900_000,
)
