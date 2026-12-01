/**
 * examples/deploy-* put online as someone would, with the SDK's deploy: packed, uploaded, built on the `node` template
 * and served at a URL of their name. Needs a Docker engine (the template is a container one); the Hono app runs on
 * every change where there is one, Next.js and Astro (minutes of install and build) with SLOW_EXAMPLES=1.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Docker from 'dockerode'
import { loanerClient, type LoanerClient } from 'loaner-sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { dockerDriver } from '../src/drivers/docker/driver.js'
import { stopAllMachines } from '../src/features/machines/pool.js'
import { testDb } from '../src/kit/index.js'

const engine = await new Docker()
  .ping()
  .then(() => true)
  .catch(() => false)
const slow = Boolean(process.env.SLOW_EXAMPLES)
const example = (name: string) => fileURLToPath(new URL(`../../../examples/${name}`, import.meta.url))

describe.skipIf(!engine)('the deploy examples', () => {
  let app: Awaited<ReturnType<typeof createApp>>
  let loaner: LoanerClient
  /** Its page, as a visitor to its URL gets it. */
  const visit = async (url: string) => {
    const page = await app.request(url, { headers: { host: new URL(url).host } })
    return [page.status, await page.text()] as const
  }

  beforeAll(async () => {
    app = await createApp({
      db: await testDb(),
      env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'deploy-examples-')), TEMPLATES_BUILTIN: 'node', MAX_MACHINES: '6' },
      drivers: [dockerDriver({ namespace: 'loaner-deploy-examples' })],
    })
    loaner = loanerClient({ url: 'http://localhost', fetch: (request) => app.fetch(request) })
    // The built-in template builds in the background at start
    for (let tries = 0; ; tries++) {
      const node = (await loaner.templates.list()).find((template) => template.name === 'node')
      if (node?.status === 'ready') break
      if (node?.status === 'failed' || tries > 300) throw new Error(`the node template: ${node?.error ?? 'not built'}`)
      await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
  }, 600_000)
  afterAll(() => stopAllMachines('the test ended'), 60_000)

  it('deploy-hono answers at its name, with its environment', async () => {
    const card = await loaner.deployments.deploy(example('deploy-hono'), {
      name: 'deploy-hono',
      env: { GREETING: 'the test' },
    })
    expect(card).toMatchObject({ status: 'ready', framework: 'node', url: 'http://deploy-hono.localhost' })
    expect(await visit(card.url!)).toEqual([200, 'Hello from the test on Loaner'])
    await loaner.deployments.delete('deploy-hono')
  }, 300_000)

  it.runIf(slow)(
    'deploy-next is built and served by next start',
    async () => {
      const card = await loaner.deployments.deploy(example('deploy-next'), { name: 'deploy-next' })
      expect(card).toMatchObject({ status: 'ready', framework: 'next' })
      expect(await visit(card.url!)).toEqual([200, expect.stringContaining('Hello from Next.js on Loaner')])
      await loaner.deployments.delete('deploy-next')
    },
    900_000,
  )

  it.runIf(slow)(
    'deploy-astro is built once and served as files',
    async () => {
      const card = await loaner.deployments.deploy(example('deploy-astro'), { name: 'deploy-astro' })
      expect(card).toMatchObject({ status: 'ready', framework: 'astro' })
      expect(await visit(card.url!)).toEqual([200, expect.stringContaining('Hello from Astro on Loaner')])
      await loaner.deployments.delete('deploy-astro')
    },
    900_000,
  )
})
