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
