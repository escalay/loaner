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
