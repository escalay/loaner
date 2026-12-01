/**
 * A machine's port at a public URL: shared, it answers anyone at `<slug>.<host>` (no key, even on a box that asks for
 * keys), streams both ways, and stops answering once unshared or once its machine ends.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { stopAllMachines } from '../src/features/machines/pool.js'
import { SAMPLE_SERVER } from '../src/features/ports/index.js'
import { isShareName, portHosts, shareAs, TLS_ASK, unshareName } from '../src/features/ports/share.js'
import { testDb } from '../src/kit/index.js'

const ADMIN = 'admin-key-for-the-share-test-0123'
let app: Awaited<ReturnType<typeof createApp>>
const api = async (path: string, init: { method?: string; body?: unknown } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? 'GET',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN}` },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  })
  return { status: res.status, body: (res.status === 204 ? {} : await res.json()) as Record<string, any> }
}
/** A visitor's request to a shared URL: no key, its host the URL's. */
const visit = (url: string, path = '/', init: RequestInit = {}) =>
  app.request(`${url}${path}`, { ...init, headers: { host: new URL(url).host, ...init.headers } })

beforeAll(async () => {
  app = await createApp({
    db: await testDb(),
    env: {
      AUTH: 'keys',
      ADMIN_KEY: ADMIN,
      STATE_DIR: mkdtempSync(join(tmpdir(), 'share-')),
      MACHINE_MEMORY_MIB: '256',
    },
  })
})
afterAll(() => stopAllMachines('the test ended'), 60_000)

describe('a shared port', () => {
  it('answers anyone at its URL, the same URL each time, until it is unshared', async () => {
    const { body: machine } = await api('/api/v1/machines', { method: 'POST', body: {} })
    await api(`/api/v1/machines/${machine.id}/commands`, {
      method: 'POST',
      body: { cmd: SAMPLE_SERVER, wait: 0, timeoutSeconds: 0 },
    })
    expect((await api(`/api/v1/machines/${machine.id}/ports/8000?wait=15`)).body.listening).toBe(true)
    const shared = await api(`/api/v1/machines/${machine.id}/ports/8000/share`, { method: 'POST' })
    expect(shared.status).toBe(201)
    expect(shared.body.url).toMatch(/^http:\/\/[a-z0-9]{24}\.localhost$/)
    const again = await api(`/api/v1/machines/${machine.id}/ports/8000/share`, { method: 'POST' })
    expect([again.status, again.body.url]).toEqual([200, shared.body.url])

    const page = await visit(shared.body.url, '/anything?x=1')
    expect([page.status, await page.text()]).toEqual([200, 'hello\n'])
    // Not a key in sight, and the API itself still asks for one
    expect((await app.request('/api/v1/machines')).status).toBe(401)
    expect((await visit(shared.body.url.replace(/\/\/[a-z0-9]{24}/, '//abcdefghijklmnopqrstuvwx'))).status).toBe(404)

    expect((await api(`/api/v1/machines/${machine.id}/ports/8000/share`, { method: 'DELETE' })).status).toBe(204)
    const gone = await visit(shared.body.url)
    expect([gone.status, await gone.text()]).toEqual([404, expect.stringContaining('unshared')])
  }, 120_000)

  it('says when nothing listens, and ends with its machine', async () => {
    const { body: machine } = await api('/api/v1/machines', { method: 'POST', body: {} })
    const { body: shared } = await api(`/api/v1/machines/${machine.id}/ports/9000/share`, { method: 'POST' })
    const idle = await visit(shared.url)
    expect([idle.status, await idle.text()]).toEqual([502, expect.stringContaining('Nothing listens on port 9000')])
    await api(`/api/v1/machines/${machine.id}`, { method: 'DELETE' })
    expect((await visit(shared.url)).status).toBe(404)
  }, 120_000)
})

const SLUG = 'k3j9a0b1c2d3e4f5g6h7i8j9'

describe('where shared ports live', () => {
  it('reads a host template both ways', () => {
    const flat = portHosts({ template: '{slug}-c2.example.com' })
    expect(flat.hostOf(SLUG, 'api.example.com')).toBe(`${SLUG}-c2.example.com`)
    expect(flat.slugOf(`${SLUG}-c2.example.com`)).toBe(SLUG)
    expect(flat.slugOf(`${SLUG}-c2.example.com:443`)).toBe(SLUG)
    expect(flat.slugOf(`${SLUG}.c2.example.com`)).toBeUndefined()
    expect(flat.slugOf(`x${SLUG}-c2.example.com`)).toBeUndefined()
  })

  it('reads a deployment’s name where a slug goes, never one that could pass for a slug', () => {
    const flat = portHosts({ template: '{slug}-c2.example.com' })
    expect(flat.slugOf('docs-site-c2.example.com')).toBe('docs-site')
    expect(flat.slugOf('focus-c2.example.com')).toBe('focus')
    expect(flat.slugOf('c2.example.com')).toBeUndefined()
    expect(flat.slugOf('www-c2.example.com')).toBeUndefined()
    expect(flat.slugOf('a.b-c2.example.com')).toBeUndefined()
    expect(isShareName('abcdefghijklmnopqrstuvwxy')).toBe(false)
    expect(isShareName('abcdefghij-klmnopqrstuvwxy')).toBe(true)
    expect(isShareName('-focus')).toBe(false)
    const own = portHosts({})
    expect(own.slugOf('focus.localhost:4400')).toBe('focus')
    expect(own.slugOf('focus.api.example.com')).toBeUndefined()
    expect(own.slugOf('focus.api.example.com', 'api.example.com')).toBe('focus')
    // The API's own host is never taken for a name under its parent domain
    expect(own.slugOf('api.example.com')).toBeUndefined()
  })

  it("puts shares under PORTS_DOMAIN, or under the API's own host", () => {
    const domain = portHosts({ domain: 'ports.example.com' })
    expect(domain.hostOf(SLUG, 'api.example.com')).toBe(`${SLUG}.ports.example.com`)
    expect(domain.slugOf(`${SLUG}.ports.example.com`)).toBe(SLUG)
    expect(domain.slugOf(`${SLUG}.api.example.com`)).toBeUndefined()
    const own = portHosts({})
    expect(own.hostOf(SLUG, 'localhost:4400')).toBe(`${SLUG}.localhost:4400`)
    expect(own.slugOf(`${SLUG}.localhost:4400`)).toBe(SLUG)
    expect(own.slugOf(`${SLUG}.api.example.com`, 'api.example.com')).toBe(SLUG)
    expect(own.slugOf(`${SLUG}.evil.example`, 'api.example.com')).toBeUndefined()
  })

  it('refuses a template without exactly one {slug}', () => {
    expect(() => portHosts({ template: 'ports.example.com' })).toThrow(/\{slug\} once/)
  })
})

describe('a shared port on a host template', () => {
  let flat: Awaited<ReturnType<typeof createApp>>
  let db: Awaited<ReturnType<typeof testDb>>
  beforeAll(async () => {
    db = await testDb()
    flat = await createApp({
      db,
      env: {
        ADMIN_KEY: ADMIN,
        STATE_DIR: mkdtempSync(join(tmpdir(), 'share-flat-')),
        MACHINE_MEMORY_MIB: '256',
        PORTS_HOST: '{slug}-c2.example.com',
        PUBLIC_HOST: 'loaner-c2.example.com',
      },
    })
  })

  it('gets a flat URL that answers, and a TLS check that passes only for it', async () => {
    const call = (path: string, init: RequestInit = {}) =>
      flat.request(path, { ...init, headers: { authorization: `Bearer ${ADMIN}`, ...init.headers } })
    const machine = (await (await call('/api/v1/machines', { method: 'POST' })).json()) as { id: string }
    const shared = (await (
      await call(`/api/v1/machines/${machine.id}/ports/9000/share`, { method: 'POST' })
    ).json()) as {
      url: string
    }
    // https under the public host, though this call reached the API at http://localhost
    expect(shared.url).toMatch(/^https:\/\/[a-z0-9]{24}-c2\.example\.com$/)
    const host = new URL(shared.url).host
    const idle = await flat.request(`${shared.url}/`, { headers: { host } })
    expect([idle.status, await idle.text()]).toEqual([502, expect.stringContaining('Nothing listens on port 9000')])

    // The check takes no key: the proxy in front makes it, about a name anyone could visit anyway
    const ask = (domain: string) => flat.request(`http://loaner${TLS_ASK}?domain=${encodeURIComponent(domain)}`)
    expect((await ask(host)).status).toBe(200)
    expect((await ask(`${SLUG}-c2.example.com`)).status).toBe(404)
    expect((await ask('steno-c2.example.com')).status).toBe(404)
    expect((await ask('')).status).toBe(404)
    await call(`/api/v1/machines/${machine.id}`, { method: 'DELETE' })
  }, 120_000)

  it('keeps a name at one URL as it moves to a new machine, and ends it with unshareName', async () => {
    const call = (path: string, init: RequestInit = {}) =>
      flat.request(path, { ...init, headers: { authorization: `Bearer ${ADMIN}`, ...init.headers } })
    const make = async () => ((await (await call('/api/v1/machines', { method: 'POST' })).json()) as { id: string }).id
    const [first, second] = [await make(), await make()]
    const reply = (machine: string) =>
      call(`/api/v1/machines/${machine}/commands`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          cmd: SAMPLE_SERVER.replace('hello\\n', machine),
          wait: 0,
          timeoutSeconds: 0,
        }),
      })
    await Promise.all([reply(first), reply(second)])
    const visit = async () => {
      const page = await flat.request('https://docs-site-c2.example.com/', {
        headers: { host: 'docs-site-c2.example.com' },
      })
      return [page.status, await page.text()]
    }
    const settle = async (want: string) => {
      for (let tries = 0; tries < 60; tries++) {
        const [status, text] = await visit()
        if (status === 200 && text === want) return
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      expect(await visit()).toEqual([200, want])
    }
    const ask = () => flat.request(`http://loaner${TLS_ASK}?domain=docs-site-c2.example.com`)
    expect((await ask()).status).toBe(404)

    await shareAs(db, 'docs-site', first, 8000)
    await settle(first)
    expect((await ask()).status).toBe(200)
    await shareAs(db, 'docs-site', second, 8000)
    await settle(second)
    // The share it had on the first machine went with the name
    const card = await call(`/api/v1/machines/${second}/ports/8000/share`, { method: 'POST' })
    expect(((await card.json()) as { url: string }).url).toBe('https://docs-site-c2.example.com')

    await unshareName(db, 'docs-site')
    expect((await visit())[0]).toBe(404)
    expect((await ask()).status).toBe(404)
    await Promise.all([first, second].map((id) => call(`/api/v1/machines/${id}`, { method: 'DELETE' })))
  }, 120_000)
})

describe('the TLS check with no domain set', () => {
  it('passes only names under PUBLIC_HOST, and none without it', async () => {
    const ask = (domain: string) => app.request(`http://loaner${TLS_ASK}?domain=${encodeURIComponent(domain)}`)
    const { body: machine } = await api('/api/v1/machines', { method: 'POST', body: {} })
    const { body: shared } = await api(`/api/v1/machines/${machine.id}/ports/9000/share`, { method: 'POST' })
    const slug = new URL(shared.url).hostname.split('.')[0]
    // This app has no PUBLIC_HOST, so it vouches for nothing
    expect((await ask(`${slug}.localhost`)).status).toBe(404)
    await api(`/api/v1/machines/${machine.id}`, { method: 'DELETE' })
  }, 120_000)
})
