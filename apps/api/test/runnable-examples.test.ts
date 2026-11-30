/**
 * The repository's examples/ run as they are, through the SDK, against a real API with container machines: what
 * someone copying one gets is what they read. Skipped without a Docker engine.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Docker from 'dockerode'
import { loanerClient } from 'loaner-sdk'
import { afterAll, describe, expect, it } from 'vitest'
import { lockedDown } from '../../../examples/locked-down.ts'
import { parallelFixes } from '../../../examples/parallel-fixes.ts'
import { shareAServer } from '../../../examples/share-a-server.ts'
import { createApp } from '../src/app.js'
import { dockerDriver } from '../src/drivers/docker/driver.js'
import { stopAllMachines } from '../src/features/machines/pool.js'
import { testDb } from '../src/kit/index.js'

const engine = await new Docker()
  .ping()
  .then(() => true)
  .catch(() => false)

const loaner = async () => {
  const app = await createApp({
    db: await testDb(),
    env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'examples-')), PUBLIC_HOST: 'loaner.example.com' },
    drivers: [dockerDriver({ namespace: 'loaner-examples' })],
  })
  return loanerClient({ url: 'http://localhost', fetch: (request) => app.fetch(request) })
}

afterAll(() => stopAllMachines('the test ended'), 60_000)

describe.skipIf(!engine)('the examples', () => {
  it('parallel-fixes finds the one fix that passes', async () => {
    expect(await parallelFixes(await loaner())).toEqual(['plus'])
  }, 180_000)

  it('share-a-server serves a page and shares it at its own host', async () => {
    const { url, page } = await shareAServer(await loaner())
    expect(page).toContain('Hello from a Loaner machine')
    expect(url).toMatch(/^https:\/\/[a-z0-9]{24}\.loaner\.example\.com$/)
  }, 300_000)

  it('locked-down reaches the mirror it may, and nothing else', async () => {
    expect(await lockedDown(await loaner())).toEqual({ mirror: true, elsewhere: false })
  }, 180_000)
})
