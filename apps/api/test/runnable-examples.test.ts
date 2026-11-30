/**
 * The repository's examples/ run as they are, through the SDK, against a real API: what someone copying one gets is
 * what they read. The quick ones run on container and wasm machines (containers skipped without a Docker engine);
 * the two that build a template take minutes, so they run only with SLOW_EXAMPLES=1.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Docker from 'dockerode'
import { loanerClient } from 'loaner-sdk'
import { afterAll, describe, expect, it } from 'vitest'
import { dataAnalysis } from '../../../examples/data-analysis.ts'
import { fixWithABrowser } from '../../../examples/fix-with-a-browser.ts'
import { lockedDown } from '../../../examples/locked-down.ts'
import { parallelFixes } from '../../../examples/parallel-fixes.ts'
import { shareAServer } from '../../../examples/share-a-server.ts'
import { createApp } from '../src/app.js'
import { dockerDriver } from '../src/drivers/docker/driver.js'
import { unkernelDriver } from '../src/drivers/unkernel/driver.js'
import { stopAllMachines } from '../src/features/machines/pool.js'
import { testDb } from '../src/kit/index.js'

const engine = await new Docker()
  .ping()
  .then(() => true)
  .catch(() => false)

const slow = Boolean(process.env.SLOW_EXAMPLES)

const loaner = async () => {
  const STATE_DIR = mkdtempSync(join(tmpdir(), 'examples-'))
  const app = await createApp({
    db: await testDb(),
    env: { STATE_DIR, PUBLIC_HOST: 'loaner.example.com', MACHINE_MEMORY_MIB: '512' },
    drivers: [
      ...(engine ? [dockerDriver({ namespace: 'loaner-examples' })] : []),
      unkernelDriver({ templatesDir: join(STATE_DIR, 'templates') }),
    ],
  })
  return loanerClient({ url: 'http://localhost', fetch: (request) => app.fetch(request) })
}

afterAll(() => stopAllMachines('the test ended'), 60_000)

describe.skipIf(!engine)('the examples, on container machines', () => {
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

  it.runIf(slow)(
    'data-analysis answers three questions from one template',
    async () => {
      const { answers } = await dataAnalysis(await loaner())
      expect(Object.keys(answers)).toHaveLength(3)
    },
    600_000,
  )

  it.runIf(slow)(
    'fix-with-a-browser keeps the one fix the browser test passes',
    async () => {
      const { results } = await fixWithABrowser(await loaner())
      expect(results.filter((result) => result.passed)).toHaveLength(1)
    },
    600_000,
  )
})

describe('the examples, on wasm machines', () => {
  it('parallel-fixes finds the one fix that passes', async () => {
    expect(await parallelFixes(await loaner(), { runtime: 'wasm' })).toEqual(['plus'])
  }, 180_000)

  it('locked-down reaches the mirror it may, and nothing else', async () => {
    expect(await lockedDown(await loaner(), { runtime: 'wasm' })).toEqual({ mirror: true, elsewhere: false })
  }, 180_000)

  it.runIf(slow)(
    'data-analysis answers three questions from one template',
    async () => {
      const { answers } = await dataAnalysis(await loaner(), { runtime: 'wasm' })
      expect(Object.keys(answers)).toHaveLength(3)
    },
    1_200_000,
  )

  it.runIf(slow)(
    'fix-with-a-browser keeps the one fix the browser test passes',
    async () => {
      const { results } = await fixWithABrowser(await loaner(), { runtime: 'wasm' })
      expect(results.filter((result) => result.passed)).toHaveLength(1)
    },
    1_200_000,
  )
})
