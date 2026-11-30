/**
 * Two Machines APIs on one engine: each gets its own namespace unless told otherwise, and one told to use another's
 * is refused it instead of sweeping that API's machines. Needs a Docker engine; skipped without one.
 */
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Docker from 'dockerode'
import { describe, expect, it } from 'vitest'
import { instanceOf } from '../src/app.js'
import { dockerDriver } from '../src/drivers/docker/driver.js'

const engine = await new Docker()
  .ping()
  .then(() => true)
  .catch(() => false)

describe('an API’s own ID', () => {
  it('is made once and kept in its state folder', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'instance-'))
    const instance = instanceOf(stateDir)
    expect(instance).toMatch(/^[0-9a-f]{8}$/)
    expect(instanceOf(stateDir)).toBe(instance)
    expect(readFileSync(join(stateDir, 'instance'), 'utf8').trim()).toBe(instance)
  })
})

describe.skipIf(!engine)('a docker namespace', () => {
  it('is refused to a second API, which then sweeps nothing, and given back to its owner', async () => {
    const namespace = 'machines-api-claimed'
    const first = dockerDriver({ namespace, instance: 'aaaa1111' })
    await first.prepare!()
    const second = dockerDriver({ namespace, instance: 'bbbb2222' })
    await expect(second.prepare!()).rejects.toThrow(/belongs to another Machines API \(instance aaaa1111\)/)
    const guest = await first.boot({
      distro: 'debian',
      memoryMiB: 256,
      cpus: 1,
      network: { mode: 'off', allow: [], deny: [] },
    })
    await second.sweep!([]).catch(() => undefined)
    expect((await guest.exec('true')).exitCode).toBe(0)
    guest.stop()
    // The owner itself, started again, is not refused
    await expect(dockerDriver({ namespace, instance: 'aaaa1111' }).prepare!()).resolves.toBeUndefined()
    await Promise.all([first.stop(), second.stop()])
  }, 180_000)
})
