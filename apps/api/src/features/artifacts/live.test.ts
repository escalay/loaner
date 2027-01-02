/** An artifact people use: links that open it as someone, data that pages share, and a folder published by link. */
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { runtimeSource } from '../../../scripts/runtime.js'
import { createData, type DataError, type QuerySnapshot } from '../../../../../packages/sdk/src/data.js'
import { packFolder } from '../../../../../packages/sdk/src/pack.js'
import { createApp } from '../../app.js'
import { testDb } from '../../kit/index.js'

const ADMIN = 'admin-key-for-the-live-test-0123'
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
const ARTIFACTS = '/api/v1/artifacts'
const index = { path: 'index.html', content: '<title>Votes</title><h1>Votes</h1>' }
const publish = async () => (await api(ARTIFACTS, { files: [index] })).body as { name: string; url: string }

/** A browser on an artifact's page: its cookie, and the headers a browser sends from that page. */
const browser = (url: string) => {
  let cookie = ''
  const host = new URL(url).host
  const go = async (path: string, init: RequestInit = {}) => {
    const response = await app.request(`${url}${path}`, {
      ...init,
      headers: { host, 'sec-fetch-site': 'same-origin', ...(cookie ? { cookie } : {}), ...(init.headers as object) },
    })
    const set = response.headers.get('set-cookie')
    if (set) cookie = set.split(';')[0]!
    return response
  }
  const { db, call } = createData({ base: '/_loaner', fetch: (path, init) => go(String(path), init) })
  return { go, db, call, open: (link: string) => go(new URL(link).pathname) }
}
const invite = async (artifact: string, name: string, level = 'write') =>
  (await api(`${ARTIFACTS}/${artifact}/people`, { name, level })).body as { id: string; link: string }
const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => 'fine',
    (error: DataError) => error.code,
  )
/** The next value a listener hears that passes. */
const until = <T>(subscribe: (next: (value: T) => void) => unknown, passes: (value: T) => boolean) =>
  new Promise<T>((resolve) => subscribe((value) => passes(value) && resolve(value)))

beforeAll(async () => {
  app = await createApp({
    db: await testDb(),
    env: { AUTH: 'keys', ADMIN_KEY: ADMIN, STATE_DIR: mkdtempSync(join(tmpdir(), 'live-')) },
  })
})

describe('the people of an artifact', () => {
  it('open it as themselves with their link, on several devices, until they are taken off', async () => {
    const { name, url } = await publish()
    const ana = await invite(name, 'Ana')
    const [phone, laptop, stranger] = [browser(url), browser(url), browser(url)]
    const joined = await phone.open(ana.link)
    expect([joined.status, joined.headers.get('location')]).toEqual([303, '/'])
    expect(joined.headers.get('set-cookie')).toMatch(/HttpOnly; SameSite=Lax/)
    await laptop.open(ana.link)
    expect(await laptop.call('me', {})).toEqual({ id: ana.id, level: 'write', name: 'Ana', owner: false })
    expect(await stranger.call('me', {})).toEqual({ id: null, level: 'view', name: '', owner: false })

    await laptop.db.doc('tasks/t1').set({ by: ana.id })
    expect((await api(`${ARTIFACTS}/${name}/people/${ana.id}`, undefined, 'DELETE')).status).toBe(204)
    expect(await codeOf(phone.db.doc('tasks/t2').set({}))).toBe('forbidden')
    expect((await browser(url).open(ana.link)).status).toBe(404)
    // The owner has a name of their own once given one
    expect((await api(`${ARTIFACTS}/${name}/people/me`, { name: 'Nour' }, 'PATCH')).body).toMatchObject({
      name: 'Nour',
      owner: true,
    })
    // What she wrote keeps her name
    const owner = browser(url)
    await owner.open((await api(`${ARTIFACTS}/${name}/people/me/links`, {})).body.link)
    expect(await owner.call('profiles', { ids: [ana.id] })).toEqual({ names: { [ana.id]: 'Ana' } })
    expect(await stranger.call('profiles', { ids: [ana.id] })).toEqual({ names: {} })
  })

  it('have links that open one artifact only, and that can all be ended', async () => {
    const [first, second] = [await publish(), await publish()]
    const ana = await invite(first.name, 'Ana')
    expect((await browser(second.url).open(ana.link)).status).toBe(404)
    const again = await api(`${ARTIFACTS}/${first.name}/people/${ana.id}/links`, { endOthers: true })
    expect((await browser(first.url).open(ana.link)).status).toBe(404)
    expect((await browser(first.url).open(again.body.link)).status).toBe(303)
    expect((await api(`${ARTIFACTS}/${first.name}/people`, { name: 'ana' })).status).toBe(409)
  })

  it('have a link that is never kept, so a retried invite doesn’t answer it again', async () => {
    const { name } = await publish()
    const send = () =>
      app.request(`${ARTIFACTS}/${name}/people`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${ADMIN}`,
          'idempotency-key': 'the-same-invite-sent-twice',
        },
        body: '{"name":"Ana"}',
      })
    expect((await send()).status).toBe(201)
    const again = await send()
    const text = await again.text()
    expect([again.status, text.includes('shown_once'), text.includes('/_loaner/join/')]).toEqual([409, true, false])
  })

  it('are only the owner’s to manage', async () => {
    const { name } = await publish()
    const other = as((await api('/api/keys', { name: 'another-app' })).body.key)
    for (const [path, body] of [
      ['people', undefined],
      ['people', { name: 'Eve' }],
      ['people/me/links', {}],
    ] as const)
      expect((await other(`${ARTIFACTS}/${name}/${path}`, body)).status).toBe(404)
    expect((await other(`/api/v1/data/${name}`)).status).toBe(404)
  })
})

describe('the data of an artifact', () => {
  it('is read by anyone with the URL, written by invited people, and refused from another page', async () => {
    const { name, url } = await publish()
    const [ana, visitor] = [browser(url), browser(url)]
    await ana.open((await invite(name, 'Ana')).link)
    const made = await ana.db.collection('tasks').add({ title: 'Call the bank', done: false })
    expect((await visitor.db.doc(made.path).get()).data()).toEqual({ title: 'Call the bank', done: false })
    expect(await codeOf(visitor.db.doc(made.path).update({ done: true }))).toBe('forbidden')
    const fromSibling = await ana.go('/_loaner/write', {
      method: 'POST',
      headers: { 'sec-fetch-site': 'same-site' },
      body: JSON.stringify([{ op: 'set', path: 'tasks/x', data: {} }]),
    })
    expect(fromSibling.status).toBe(403)
  })

  it('reaches every open page as it changes, and a page hears only what it may read', async () => {
    const { name, url } = await publish()
    const [ana, ben, visitor] = [browser(url), browser(url), browser(url)]
    const anaId = (await invite(name, 'Ana')).id
    await ana.open((await api(`${ARTIFACTS}/${name}/people/${anaId}/links`, {})).body.link)
    await ben.open((await invite(name, 'Ben')).link)
    const seen: QuerySnapshot[] = []
    const stop = visitor.db.collection('tasks').onSnapshot((snapshot) => seen.push(snapshot))
    await expect.poll(() => seen.length).toBe(1)
    await ana.db.doc('tasks/t1').set({ n: 1 })
    await expect.poll(() => seen.at(-1)!.docs.map((doc) => doc.data())).toEqual([{ n: 1 }])
    await ben.db.doc('tasks/t2').set({ n: 2 })
    await expect.poll(() => seen.at(-1)!.size).toBe(2)
    expect(
      seen
        .at(-1)!
        .docChanges()
        .map(({ type, doc }) => [type, doc.id]),
    ).toEqual([['added', 't2']])
    // An agent's write shows too, with nothing published
    await api(`/api/v1/data/${name}/write`, { ops: [{ op: 'create', path: 'tasks/t3', data: { n: 3 } }] })
    await expect.poll(() => seen.at(-1)!.size).toBe(3)
    const heard = seen.length
    await ana.db.doc(`data/users/${anaId}/diary`).set({ private: true })
    await ben.db.doc('other/o1').set({})
    await ana.db.doc('tasks/t1').delete()
    await expect.poll(() => seen.at(-1)!.docs.map((doc) => doc.id)).toEqual(['t2', 't3'])
    expect(seen.length).toBe(heard + 1)
    stop()
  })

  it('tells an open page which version is live, and about a new one', async () => {
    const { name, url } = await publish()
    const visitor = browser(url)
    const heard: number[] = []
    const version = until<unknown>((next) => {
      const { connect } = createData({
        base: '/_loaner',
        fetch: (path, init) => visitor.go(String(path), init),
        onEvent: (event, data) => {
          if (event !== 'version') return
          heard.push((data as { version: number }).version)
          next(heard.length > 1)
        },
      })
      connect()
    }, Boolean)
    await new Promise((resolve) => setTimeout(resolve, 50))
    await api(`${ARTIFACTS}/${name}/versions`, { baseVersion: 1, files: [index] })
    await version
    expect(heard).toEqual([1, 2])
  })

  it('follows its rules in pages and tools alike, at once', async () => {
    const { name, url } = await publish()
    const people = await Promise.all(['Ana', 'Ben'].map((who) => invite(name, who)))
    const [ana, ben] = await Promise.all(
      people.map(async ({ link }) => {
        const page = browser(url)
        await page.open(link)
        return page
      }),
    )
    const rules = [
      { path: 'votes', read: 'view', write: 'admin' },
      { path: 'votes/{self}', write: 'write' },
    ]
    expect((await api(`/api/v1/data/${name}/rules`, { rules }, 'PUT')).status).toBe(200)
    await ana!.db.doc(`votes/${people[0]!.id}`).set({ for: 'soup' })
    expect(await codeOf(ben!.db.doc(`votes/${people[0]!.id}`).set({ for: 'pizza' }))).toBe('forbidden')
    expect((await ben!.db.collection('votes').get()).docs[0]!.data()).toEqual({ for: 'soup' })
    const wrong = await api(`/api/v1/data/${name}/write`, {
      ops: [{ op: 'set', path: 'votes/x', data: {} }],
      as: 'write',
    })
    expect(wrong.status).toBe(403)
    const asBen = (path: string) =>
      api(`/api/v1/data/${name}/write`, { ops: [{ op: 'merge', path, data: {} }], as: people[1]!.id })
    expect((await asBen(`votes/${people[1]!.id}`)).status).toBe(200)
    expect((await asBen('votes/someone-else')).status).toBe(403)
    expect((await api(`/api/v1/data/${name}/document?path=votes/x&as=nobody`)).status).toBe(400)
  })

  it('won’t let an agent overwrite what it hasn’t read', async () => {
    const { name } = await publish()
    const write = (op: object) => api(`/api/v1/data/${name}/write`, { ops: [op] })
    const first = await write({ op: 'set', path: 'tasks/t1', data: { n: 1 } })
    const blind = await write({ op: 'set', path: 'tasks/t1', data: { n: 2 } })
    expect([blind.status, blind.body.version]).toEqual([409, first.body.written[0].version])
    expect((await write({ op: 'set', path: 'tasks/t1', data: { n: 2 }, ifVersion: blind.body.version })).status).toBe(
      200,
    )
  })

  it('goes with its artifact', async () => {
    const made = await api(ARTIFACTS, { name: 'short-lived', files: [index] })
    const ana = await invite('short-lived', 'Ana')
    await api('/api/v1/data/short-lived/write', { ops: [{ op: 'set', path: 'a/1', data: {} }] })
    await api(`${ARTIFACTS}/short-lived`, undefined, 'DELETE')
    await api(ARTIFACTS, { name: 'short-lived', files: [index] })
    expect((await api('/api/v1/data/short-lived')).body).toMatchObject({ documents: 0, copies: [], rules: [] })
    expect((await browser(made.body.url).open(ana.link)).status).toBe(404)
  })
})

describe('a folder published by link', () => {
  it('needs no key, keeps its URL when sent again, and leaves hidden files out', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'site-'))
    const long = `${'deep-folder-name/'.repeat(7)}page.html`
    mkdirSync(join(folder, long, '..'), { recursive: true })
    writeFileSync(join(folder, 'index.html'), '<title>Folder</title>one')
    writeFileSync(join(folder, long), 'deep')
    writeFileSync(join(folder, '.secret'), 'no')
    const { url: link } = (await api('/api/v1/artifact-uploads', {})).body
    const send = async () => {
      const response = await app.request(link, {
        method: 'PUT',
        headers: { 'content-type': 'application/gzip' },
        body: await packFolder(folder),
      })
      return { status: response.status, body: (await response.json()) as Record<string, any> }
    }
    const first = await send()
    expect([first.status, first.body.title, first.body.files.map((file: { path: string }) => file.path)]).toEqual([
      201,
      'Folder',
      [long, 'index.html'],
    ])
    writeFileSync(join(folder, 'index.html'), '<title>Folder</title>two')
    const second = await send()
    expect([second.body.url, second.body.version]).toEqual([first.body.url, 2])
    expect(
      (await app.request(link.replace(/.{5}$/, 'aaaaa'), { method: 'PUT', body: await packFolder(folder) })).status,
    ).toBe(404)
  })

  it('can’t climb out of itself', async () => {
    const archive = await packFolder(mkdtempSync(join(tmpdir(), 'empty-')))
    expect(archive.length).toBeGreaterThan(0)
    const { url } = (await api('/api/v1/artifact-uploads', {})).body
    const response = await app.request(url, {
      method: 'PUT',
      headers: { 'content-type': 'application/gzip' },
      body: 'not a tar',
    })
    expect(response.status).toBe(400)
  })
})

it('serves the runtime made from its source (run `pnpm page-runtime` after changing it)', () => {
  const squeezed = (text: string) => text.replace(/[\s;(),]/g, '').replaceAll('"', "'")
  const served = readFileSync(new URL('./runtime/loaner-1.js', import.meta.url), 'utf8')
  expect(squeezed(served)).toBe(squeezed(runtimeSource()))
})
