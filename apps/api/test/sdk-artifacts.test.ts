/** Artifacts from code and from the command line, as their README shows them. */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { serve } from '@hono/node-server'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createCli } from '../../../packages/sdk/cli/engine/index.js'
import { jobs } from '../../../packages/sdk/cli/jobs/index.js'
import { loanerClient } from '../../../packages/sdk/src/index.js'
import { createApp } from '../src/app.js'
import { testDb } from '../src/kit/index.js'

const ADMIN = 'admin-key-for-the-sdk-artifacts'
let server: ReturnType<typeof serve>
let url: string
const snapshot = JSON.parse(readFileSync(new URL('../../../packages/sdk/cli/commands.json', import.meta.url), 'utf8'))

beforeAll(async () => {
  const app = await createApp({
    db: await testDb(),
    env: { AUTH: 'keys', ADMIN_KEY: ADMIN, STATE_DIR: mkdtempSync(join(tmpdir(), 'sdk-artifacts-')) },
  })
  url = await new Promise((resolve) => {
    server = serve({ fetch: app.fetch, port: 0 }, ({ port }) => resolve(`http://localhost:${port}`))
  })
})
afterAll(() => void server.close())

it('publishes, updates, invites and reads what people saved', async () => {
  const { artifacts } = loanerClient({ url, key: ADMIN })
  const page = await artifacts.publish({ 'index.html': '<title>Lunch</title>one', 'dot.png': new Uint8Array([1, 2]) })
  const next = await artifacts.update(
    page.name,
    { 'index.html': '<title>Lunch</title>two' },
    { baseVersion: page.version },
  )
  expect([next.version, next.url, next.files.length]).toEqual([2, page.url, 2])
  expect((await artifacts.restore(page.name, { baseVersion: 2, version: 1 })).version).toBe(3)
  const { link } = await artifacts.invite(page.name, 'Ana')
  expect(link).toContain('/_loaner/join/')
  expect((await artifacts.people(page.name)).map((one) => one.name)).toEqual(['Owner', 'Ana'])
  const data = artifacts.data(page.name)
  await data.write([{ op: 'create', path: 'votes/v1', data: { place: 'soup' } }])
  expect((await data.query({ collection: 'votes' })).documents[0]!.data).toEqual({ place: 'soup' })
  await artifacts.delete(page.name)
  expect(await artifacts.list()).toEqual([])
})

it('publishes a folder from the command line, signed in or with a link', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'cli-site-'))
  writeFileSync(join(folder, 'index.html'), '<title>Site</title><img src="gone.png">')
  const loaner = async (argv: string[], env: Record<string, string> = { LOANER_URL: url, LOANER_API_KEY: ADMIN }) => {
    let [out, err] = ['', '']
    const cli = createCli({
      name: 'loaner',
      envPrefix: 'LOANER',
      version: '0.0.0',
      snapshot,
      jobs,
      io: {
        stdout: { write: (text: string) => (out += text) },
        stderr: { write: (text: string) => (err += text) },
        stdin: Readable.from(['']) as never,
        env,
        configDir: mkdtempSync(join(tmpdir(), 'cli-config-')),
      },
    })
    return { code: await cli.run(argv), out, err }
  }
  const first = await loaner(['publish', folder, '--name', 'cli-site'])
  expect(first.code, first.err).toBe(0)
  expect(first.out.trim()).toMatch(/^http:\/\/cli-site\.localhost/)
  expect(first.err).toContain("isn't one of its files")
  expect((await loaner(['publish', folder, '--name', 'cli-site'])).err).toContain('version 2')

  const made = await fetch(`${url}/api/v1/artifact-uploads`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
    body: '{"name":"cli-site"}',
  })
  const { url: link } = (await made.json()) as { url: string }
  const linked = await loaner(['publish', folder, '--upload', link], {})
  expect(linked.code, linked.err).toBe(0)
  expect(linked.err).toContain('version 3')
})
