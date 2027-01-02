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

/** What the client has called so far, as the API's own operations: `POST /api/v1/artifacts/{name}/edits`. */
const called = new Set<string>()
const client = () =>
  loanerClient({
    url,
    key: ADMIN,
    fetch: (request) => {
      called.add(`${request.method} ${new URL(request.url).pathname}`)
      return fetch(request)
    },
  })

it('publishes, updates, invites and reads what people saved', async () => {
  const { artifacts } = client()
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

it('edits, looks, locks and manages people and data: every artifact, data and URL route has a method', async () => {
  const { artifacts, urls } = client()
  expect((await artifacts.guide('design')).text).toContain('# Design a page')
  const page = await artifacts.publish({ 'index.html': '<title>Lunch</title>one' }, { password: 'green kettle' })
  expect(page.locked).toBe(true)
  const edited = await artifacts.edit(page.name, [{ oldText: 'one', newText: 'two' }], { baseVersion: 1 })
  expect((await artifacts.read(page.name)).content).toContain('two')
  expect((await artifacts.read(page.name, 'index.html', { version: 1 })).content).toContain('one')
  expect((await artifacts.versions(page.name)).map((one) => one.version)).toEqual([edited.version, 1])
  expect((await artifacts.get(page.name)).version).toBe(2)
  // No browser here to look with: the answer says what to set
  await expect(artifacts.look(page.name)).rejects.toThrow('DATA_ORIGIN')

  const ana = await artifacts.invite(page.name, 'Ana')
  expect((await artifacts.changePerson(page.name, ana.id, { name: 'Anna', level: 'admin' })).name).toBe('Anna')
  expect((await artifacts.link(page.name, ana.id, { endOthers: true })).link).not.toBe(ana.link)
  await artifacts.uninvite(page.name, ana.id)
  expect(await artifacts.people(page.name)).toHaveLength(1)

  const data = artifacts.data(page.name)
  await data.write([{ op: 'create', path: 'votes/v1', data: { place: 'soup' } }])
  expect((await data.get('votes/v1')).data).toEqual({ place: 'soup' })
  await data.setRules([{ path: 'votes', read: 'admin' }])
  expect((await data.query({ collection: 'votes', as: 'view' }).catch((error) => error)).documents ?? []).toEqual([])
  const { copies, collections } = await data.info()
  expect(collections).toEqual([{ name: 'votes', documents: 1 }])
  await data.restore(copies[0]!)

  expect(await urls.list()).toEqual([expect.objectContaining({ name: page.name, kind: 'artifact', locked: true })])
  await urls.unlock(page.name)
  expect((await urls.lock(page.name)).password).toMatch(/\S{4,}/)

  const folder = mkdtempSync(join(tmpdir(), 'sdk-site-'))
  writeFileSync(join(folder, 'index.html'), '<title>Folder</title>')
  expect((await artifacts.publishFolder(folder, { password: 'green kettle' })).locked).toBe(true)
  await artifacts.delete(page.name)

  const { paths } = (await (await fetch(`${url}/openapi.json`)).json()) as {
    paths: Record<string, Record<string, { tags?: string[] }>>
  }
  const missing = Object.entries(paths).flatMap(([path, methods]) =>
    Object.entries(methods)
      .filter(([, operation]) => operation.tags?.some((tag) => ['Artifacts', 'Data', 'URLs'].includes(tag)))
      .map(([method]) => `${method.toUpperCase()} ${path}`)
      // A picture is an address to open, in look()'s answer
      .filter((operation) => operation !== 'GET /api/v1/artifact-looks/{id}/{picture}')
      .filter((operation) => {
        const shape = new RegExp(`^${operation.replace(/\{[^}]+\}/g, '[^/]+')}$`)
        return ![...called].some((one) => shape.test(one))
      }),
  )
  expect(missing).toEqual([])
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

  const locked = await loaner(['publish', folder, '--password', 'green kettle', '--json'])
  expect(locked.code, locked.err).toBe(0)
  const { name } = JSON.parse(locked.out) as { name: string }
  expect((await client().artifacts.get(name)).locked).toBe(true)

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
