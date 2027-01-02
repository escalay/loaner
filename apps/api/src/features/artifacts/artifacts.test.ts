/** Publishing a page and changing it, as an agent does it, and opening it, as a visitor does. */
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.js'
import { testDb } from '../../kit/index.js'
import { TLS_ASK } from '../ports/share.js'
import { warningsFor } from './check.js'

const ADMIN = 'admin-key-for-the-artifacts-test'
const STATE_DIR = mkdtempSync(join(tmpdir(), 'artifacts-'))
let app: Awaited<ReturnType<typeof createApp>>

const as =
  (key: string) =>
  async (path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: res.status, body: (res.status === 204 ? {} : await res.json()) as Record<string, any> }
  }
const api = as(ADMIN)
const visit = (url: string, path = '/', init: RequestInit = {}) =>
  app.request(`${url}${path}`, { ...init, headers: { host: new URL(url).host, ...init.headers } })

const ARTIFACTS = '/api/v1/artifacts'
const page = (text: string) =>
  `<!doctype html><meta name="viewport" content="width=device-width"><title>Lunch &amp; learn</title><h1>${text}</h1>`
const index = (text: string) => ({ path: 'index.html', content: page(text) })
const publish = async (...files: { path: string; content: string; encoding?: string }[]) =>
  (await api(ARTIFACTS, { files })).body
const blobs = () =>
  readdirSync(join(STATE_DIR, 'artifacts'), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .length

beforeAll(async () => {
  app = await createApp({
    db: await testDb(),
    env: { AUTH: 'keys', ADMIN_KEY: ADMIN, STATE_DIR, ARTIFACT_VERSIONS: '3', PUBLIC_HOST: 'localhost' },
  })
})

describe('an artifact', () => {
  it('goes dark with its switch, and comes back', async () => {
    const { url } = await publish(index('Seen'))
    await api('/api/features/artifacts', { on: false }, 'PATCH')
    expect([(await api(ARTIFACTS)).status, (await visit(url)).status]).toEqual([403, 404])
    await api('/api/features/artifacts', { on: true }, 'PATCH')
    expect([(await api(ARTIFACTS)).status, (await visit(url)).status]).toEqual([200, 200])
  })

  it('is online the moment it is published, with no key, and keeps its URL across versions', async () => {
    const made = await publish(index('One'), { path: 'css/site.css', content: 'h1{color:green}' })
    expect(made).toMatchObject({ title: 'Lunch & learn', version: 1, warnings: [] })
    expect(made.url).toMatch(/^http:\/\/[a-z0-9]{24}\.localhost$/)
    expect((await visit(made.url, '/favicon.ico')).headers.get('content-type')).toBe('image/svg+xml')
    const opened = await visit(made.url)
    expect([opened.status, await opened.text()]).toEqual([200, page('One')])
    expect(opened.headers.get('referrer-policy')).toBe('no-referrer')
    expect(opened.headers.get('content-security-policy')).toContain("connect-src 'self'")

    const next = await api(`${ARTIFACTS}/${made.name}/versions`, { baseVersion: 1, files: [index('Two')] })
    expect([next.status, next.body.version, next.body.url]).toEqual([201, 2, made.url])
    expect(await (await visit(made.url)).text()).toBe(page('Two'))
    const style = await visit(made.url, '/css/site.css')
    expect([style.headers.get('content-type'), await style.text()]).toEqual([
      'text/css; charset=utf-8',
      'h1{color:green}',
    ])
  })

  it('refuses a change made from an older version, and says which one is live', async () => {
    const { name } = await publish(index('One'))
    const change = (text: string) => api(`${ARTIFACTS}/${name}/versions`, { baseVersion: 1, files: [index(text)] })
    const both = await Promise.all([change('A'), change('B')])
    expect(both.map((one) => one.status).sort()).toEqual([201, 409])
    expect(both.find((one) => one.status === 409)!.body).toMatchObject({ version: 2 })
  })

  it('takes edits all together or not at all', async () => {
    const { name } = await publish(index('One two'))
    const edits = (list: { oldText: string; newText: string }[]) =>
      api(`${ARTIFACTS}/${name}/edits`, { baseVersion: 1, edits: list })
    const refused = await edits([
      { oldText: 'One', newText: 'Three' },
      { oldText: 'missing', newText: '' },
    ])
    expect(refused.status).toBe(422)
    const edited = await edits([{ oldText: 'One two', newText: 'Three' }])
    expect([edited.status, edited.body.version]).toEqual([201, 2])
    expect(edited.body.snippets[0].text).toContain('Three')
  })

  it('goes back to an earlier version, and keeps only as many as it is told to', async () => {
    const { name, url } = await publish(index('v1'))
    for (const version of [1, 2])
      await api(`${ARTIFACTS}/${name}/versions`, { baseVersion: version, files: [index(`v${version + 1}`)] })
    const back = await api(`${ARTIFACTS}/${name}/restore`, { baseVersion: 3, version: 2 })
    expect(back.body.version).toBe(4)
    expect(await (await visit(url)).text()).toBe(page('v2'))
    const { versions } = (await api(`${ARTIFACTS}/${name}/versions`)).body
    expect(versions.map((one: { version: number }) => one.version)).toEqual([4, 3, 2])
    expect((await api(`${ARTIFACTS}/${name}/restore`, { baseVersion: 4, version: 1 })).status).toBe(404)
  })

  it('is gone with its files once deleted, while files another artifact holds stay', async () => {
    const shared = { path: 'shared.txt', content: 'held by both' }
    const before = blobs()
    const first = await publish(index('only in the first'), shared)
    const second = await publish(index('only in the second'), shared)
    expect(blobs()).toBe(before + 3)
    expect((await api(`${ARTIFACTS}/${first.name}`, undefined, 'DELETE')).status).toBe(204)
    expect((await visit(first.url)).status).toBe(404)
    expect(blobs()).toBe(before + 2)
    expect(await (await visit(second.url, '/shared.txt')).text()).toBe('held by both')
  })

  it('belongs to whoever published it', async () => {
    const { body: key } = await api('/api/keys', { name: 'other-app' })
    const other = as(key.key)
    const { name } = await publish(index('Mine'))
    expect((await other(`${ARTIFACTS}/${name}`)).status).toBe(404)
    expect((await other(`${ARTIFACTS}/${name}/versions`, { baseVersion: 1, files: [index('x')] })).status).toBe(404)
    expect((await other(ARTIFACTS)).body._embedded.artifacts).toEqual([])
  })

  it('shares its names with deployments, and its host gets a certificate', async () => {
    const made = await api(ARTIFACTS, { name: 'team-lunch', files: [index('Lunch')] })
    expect(made.body.url).toBe('http://team-lunch.localhost')
    const again = await api(ARTIFACTS, { name: 'team-lunch', files: [index('Lunch')] })
    expect([again.status, again.body.detail]).toEqual([409, expect.stringContaining('baseVersion 1')])
    expect((await api('/api/v1/deployments', { name: 'team-lunch', upload: true })).status).toBe(409)
    await api('/api/v1/deployments', { name: 'docs-site', upload: true })
    expect((await api(ARTIFACTS, { name: 'docs-site', files: [index('Docs')] })).status).toBe(409)
    const { name } = await publish(index('tls'))
    const ask = (host: string) => app.request(`${TLS_ASK}?domain=${host}`)
    expect((await ask(`${name}.localhost`)).status).toBe(200)
    expect((await ask('abcdefghijklmnopqrstuvwx.localhost')).status).toBe(404)
  })

  it('serves folders and clean paths, keeps what it can’t, and answers 304 to what a browser has', async () => {
    const png = Buffer.from([137, 80, 78, 71, 0, 255]).toString('base64')
    const { url, name } = await publish(
      index('Home'),
      { path: 'about.html', content: page('About') },
      { path: 'docs/index.html', content: page('Docs') },
      { path: 'logo.png', content: png, encoding: 'base64' },
    )
    expect(await (await visit(url, '/about')).text()).toBe(page('About'))
    expect(await (await visit(url, '/docs/')).text()).toBe(page('Docs'))
    const logo = await visit(url, '/logo.png')
    expect([...new Uint8Array(await logo.arrayBuffer())]).toEqual([137, 80, 78, 71, 0, 255])
    const again = await visit(url, '/logo.png', { headers: { 'if-none-match': logo.headers.get('etag')! } })
    expect(again.status).toBe(304)
    expect((await visit(url, '/missing.js')).status).toBe(404)
    expect((await visit(url, '/', { method: 'POST' })).status).toBe(405)
    const read = await api(`${ARTIFACTS}/${name}/file?path=logo.png`)
    expect(read.body).toMatchObject({ encoding: 'base64', content: png, version: 1 })
  })

  it.each(['../up.html', '/index.html', '.env', 'a//b', '_loaner/x.js', 'a/./b'])(
    'refuses the path %s',
    async (path) => {
      expect((await api(ARTIFACTS, { files: [index('x'), { path, content: 'x' }] })).status).toBe(400)
    },
  )

  it('needs an index.html', async () => {
    const { status, body } = await api(ARTIFACTS, { files: [{ path: 'page.html', content: 'x' }] })
    expect([status, body.detail]).toEqual([400, expect.stringContaining('index.html')])
  })
})

describe('the guide', () => {
  it('answers every topic, and its starter pages publish with no warnings', async () => {
    const { topics } = (await api('/api/v1/artifact-guide')).body
    for (const { topic } of topics) {
      const { status, body } = await api(`/api/v1/artifact-guide?topic=${topic}`)
      expect([topic, status, body.text.length > 500]).toEqual([topic, 200, true])
      if (!topic.startsWith('starter-')) continue
      const made = await publish({ path: 'index.html', content: body.text })
      expect([topic, made.warnings]).toEqual([topic, []])
    }
  })

  it('names only classes and colours the theme has', async () => {
    const { url } = await publish(index('Themed'))
    const css = await (await visit(url, '/_loaner/theme-1.css')).text()
    // Readable at the API's own address too, with no key, before anything is published
    expect(await (await app.request('/_loaner/theme-1.css')).text()).toBe(css)
    expect((await app.request('/_loaner/loaner-1.js')).status).toBe(200)
    const { text } = (await api('/api/v1/artifact-guide?topic=design')).body
    const named = [
      ...[...text.matchAll(/`(\.[a-z]+)`/g)].map(([, name]) => name),
      ...[...text.matchAll(/`(--[a-z0-9-]+)`/g)].map(([, name]) => `${name}:`),
    ].filter((name) => name !== '.actions')
    expect(named.filter((name) => !css.includes(name))).toEqual([])
  })
})

describe('the warnings a publish gives', () => {
  const files = [
    { path: 'index.html', sha256: '', bytes: 0, type: '' },
    { path: 'app.js', sha256: '', bytes: 0, type: '' },
  ]
  const warnings = (html: string) => warningsFor('index.html', `${page('x')}${html}`, files)

  it('name what the browser would block or not find, without a word about what works', () => {
    expect(
      warnings(
        '<script src="app.js"></script><script src="https://cdn.jsdelivr.net/npm/d3@7"></script><img src="data:image/png;base64,AA"><!-- <img src="gone.png"> -->',
      ),
    ).toEqual([])
    expect(warnings('<script src="https://evil.example/x.js"></script>')[0]).toContain('is blocked')
    expect(warnings('<img src="https://example.com/a.png">')[0]).toContain('publish it as a file')
    expect(warnings('<img src="missing.png">')[0]).toContain("isn't one of its files")
    expect(warnings('<script>fetch("https://api.example.com")</script>')[0]).toContain('calls another site')
  })

  it('name a page with no title or viewport', () => {
    expect(warningsFor('index.html', '<h1>Hi</h1>', files)).toHaveLength(2)
  })
})
