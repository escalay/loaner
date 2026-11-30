/**
 * The repository's examples/ run as they are, through the SDK, against a real API: what someone copying one gets is
 * what they read. Wasm machines need no Docker and start in a fraction of a second, so the quick examples run there
 * on every change (what they do on containers is test/containers.test.ts's). The two that build a template take
 * minutes, so they run only with SLOW_EXAMPLES=1, on both runtimes.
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
import { createApp } from '../src/app.js'
import { dockerDriver } from '../src/drivers/docker/driver.js'
import { unkernelDriver } from '../src/drivers/unkernel/driver.js'
import { stopAllMachines } from '../src/features/machines/pool.js'
import { testDb } from '../src/kit/index.js'

const slow = Boolean(process.env.SLOW_EXAMPLES)
const engine =
  slow &&
  (await new Docker()
    .ping()
    .then(() => true)
    .catch(() => false))

const loaner = async () => {
  const STATE_DIR = mkdtempSync(join(tmpdir(), 'examples-'))
  const app = await createApp({
    db: await testDb(),
    env: { STATE_DIR, PUBLIC_HOST: 'loaner.example.com', MACHINE_MEMORY_MIB: '512' },
    drivers: [
      unkernelDriver({ templatesDir: join(STATE_DIR, 'templates') }),
      ...(engine ? [dockerDriver({ namespace: 'loaner-examples' })] : []),
    ],
  })
  return loanerClient({ url: 'http://localhost', fetch: (request) => app.fetch(request) })
}

afterAll(() => stopAllMachines('the test ended'), 60_000)

describe('the examples, on wasm machines', () => {
  it('parallel-fixes finds the one fix that passes', async () => {
    expect(await parallelFixes(await loaner(), { runtime: 'wasm' })).toEqual(['plus'])
  }, 180_000)

  it('locked-down reaches the mirror it may, and nothing else', async () => {
    expect(await lockedDown(await loaner(), { runtime: 'wasm' })).toEqual({ mirror: true, elsewhere: false })
  }, 180_000)
})

describe.runIf(slow)('the template examples', () => {
  const runtimes: ('wasm' | 'container')[] = engine ? ['wasm', 'container'] : ['wasm']
  for (const runtime of runtimes) {
    it(`data-analysis answers three questions from one template (${runtime})`, async () => {
      const { answers, charts } = await dataAnalysis(await loaner(), { runtime })
      expect([Object.keys(answers).length, charts.length]).toEqual([3, 3])
    }, 1_200_000)

    it(`fix-with-a-browser keeps the one fix the browser test passes (${runtime})`, async () => {
      const { results } = await fixWithABrowser(await loaner(), { runtime })
      expect(results.filter((result) => result.passed)).toHaveLength(1)
    }, 1_200_000)
  }
})
