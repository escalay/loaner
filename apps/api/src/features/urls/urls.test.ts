/** A password on a public URL: asked before anything is served, right once for a month, and never told to an app. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.js'
import { testDb } from '../../kit/index.js'
import { stopAllMachines } from '../machines/pool.js'

const ADMIN = 'admin-key-for-the-urls-test-0123'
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
const visit = (
  url: string,
  path = '/',
  { headers, ...init }: RequestInit & { headers?: Record<string, string> } = {},
) => app.request(`${url}${path}`, { ...init, headers: { host: new URL(url).host, accept: 'text/html', ...headers } })
const type = (url: string, password: string, { next = '/', from = '1.1.1.1' } = {}) =>
  visit(url, '/_loaner/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-from': from },
    body: new URLSearchParams({ password, next }).toString(),
  })
const passOf = (response: Response) => ({ cookie: response.headers.get('set-cookie')!.split(';')[0]! })
const publish = async (more: object = {}) =>
  (
    await api('/api/v1/artifacts', {
      files: [{ path: 'index.html', content: '<title>Plans</title>secret plans' }],
      ...more,
    })
  ).body as { name: string; url: string; locked: boolean }

beforeAll(async () => {
  app = await createApp({
    db: await testDb(),
    env: {
      AUTH: 'keys',
      ADMIN_KEY: ADMIN,
      ADDRESS_HEADER: 'x-from',
      MACHINE_MEMORY_MIB: '256',
      STATE_DIR: mkdtempSync(join(tmpdir(), 'urls-')),
    },
  })
})
afterAll(() => stopAllMachines('the test ended'), 60_000)

describe('a locked URL', () => {
  it('shows nothing of the page until the password is right, then goes where the visitor was going', async () => {
    const { url, locked } = await publish({ password: 'open sesame' })
    expect(locked).toBe(true)
    const shut = await visit(url, '/?x=1')
    const page = await shut.text()
    expect([shut.status, page.includes('secret plans'), page.includes('name="next" value="/?x=1"')]).toEqual([
      401,
      false,
      true,
    ])
    const wrong = await type(url, 'open says me')
    expect([
      wrong.status,
      (await wrong.text()).includes('isn’t the password'),
      wrong.headers.get('set-cookie'),
    ]).toEqual([401, true, null])
    const right = await type(url, 'open sesame', { next: '/?x=1' })
    expect([right.status, right.headers.get('location')]).toEqual([303, '/?x=1'])
    expect(right.headers.get('set-cookie')).toMatch(/HttpOnly; SameSite=Lax/)
    expect(await (await visit(url, '/', { headers: passOf(right) })).text()).toContain('secret plans')
    // Its data calls are behind the same door
    expect((await visit(url, '/_loaner/live')).status).toBe(401)
  })

  it('never sends anyone to another site', async () => {
    const { url } = await publish({ password: 'open sesame' })
    for (const next of ['https://evil.example', '//evil.example', '/\\evil.example', '/_loaner/unlock'])
      expect((await type(url, 'open sesame', { next })).headers.get('location')).toBe('/')
  })

  it('takes the password in a header from a script, and answers it in JSON', async () => {
    const { url } = await publish({ password: 'open sesame' })
    const shut = await visit(url, '/', { headers: { accept: '*/*' } })
    expect([shut.status, (await shut.json()).code]).toEqual([401, 'locked'])
    expect((await visit(url, '/', { headers: { 'x-loaner-password': 'open sesame' } })).status).toBe(200)
  })

  it('slows down whoever guesses, and nobody else', async () => {
    const { url } = await publish({ password: 'open sesame' })
    for (let tries = 0; tries < 10; tries++)
      expect((await type(url, `guess ${tries}`, { from: '6.6.6.6' })).status).toBe(401)
    expect((await type(url, 'open sesame', { from: '6.6.6.6' })).status).toBe(429)
    expect((await type(url, 'open sesame', { from: '7.7.7.7' })).status).toBe(303)
  })

  it('asks everyone again after a new password, and nobody once it is off', async () => {
    const { name, url } = await publish()
    const made = await api(`/api/v1/urls/${name}/password`, {}, 'PUT')
    expect(made.body.password).toMatch(/^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/)
    const pass = passOf(await type(url, made.body.password))
    expect((await visit(url, '/', { headers: pass })).status).toBe(200)
    await api(`/api/v1/urls/${name}/password`, { password: 'another one' }, 'PUT')
    expect((await visit(url, '/', { headers: pass })).status).toBe(401)
    await api(`/api/v1/urls/${name}/password`, undefined, 'DELETE')
    expect((await visit(url)).status).toBe(200)
  })

  it('opens one URL only, with its own pass', async () => {
    const [first, second] = [await publish({ password: 'open sesame' }), await publish({ password: 'open sesame' })]
    const pass = passOf(await type(first.url, 'open sesame'))
    expect((await visit(second.url, '/', { headers: pass })).status).toBe(401)
  })

  it('lets in people who were invited, by their own link', async () => {
    const { name, url } = await publish({ password: 'open sesame' })
    const { link } = (await api(`/api/v1/artifacts/${name}/people`, { name: 'Ana' })).body
    const joined = await visit(url, new URL(link).pathname)
    expect(joined.status).toBe(303)
    expect((await visit(url, '/', { headers: passOf(joined) })).status).toBe(200)
    expect((await visit(url, '/_loaner/join/' + 'a'.repeat(40))).status).toBe(401)
  })

  it('is its owner’s to lock, and goes with what it locked', async () => {
    await publish({ name: 'team-plans', password: 'open sesame' })
    const other = as((await api('/api/keys', { name: 'another' })).body.key)
    expect((await other('/api/v1/urls/team-plans/password', {}, 'PUT')).status).toBe(404)
    expect((await other('/api/v1/urls')).body.urls).toEqual([])
    await api('/api/v1/artifacts/team-plans', undefined, 'DELETE')
    const { url } = await publish({ name: 'team-plans' })
    expect((await visit(url)).status).toBe(200)
  })

  it('stands in front of a machine’s port, and keeps its pass from the app', async () => {
    const { body: machine } = await api('/api/v1/machines', { name: 'echo-box' })
    const ECHO =
      'perl -MIO::Socket::INET -e \'my $s = IO::Socket::INET->new(LocalAddr => "0.0.0.0", LocalPort => 8000, Listen => 5, ReuseAddr => 1) or die $!; while (my $c = $s->accept) { sysread $c, my $r, 4096; print $c "HTTP/1.0 200 OK\\r\\ncontent-type: text/plain\\r\\n\\r\\n$r"; close $c }\''
    await api(`/api/v1/machines/${machine.id}/commands`, { cmd: ECHO, wait: 0, timeoutSeconds: 0 })
    await api(`/api/v1/machines/${machine.id}/ports/8000?wait=15`)
    const { url } = (await api(`/api/v1/machines/${machine.id}/ports/8000/share`, { password: 'open sesame' })).body
    expect((await visit(url)).status).toBe(401)
    const { cookie } = passOf(await type(url, 'open sesame'))
    const heard = (await (await visit(url, '/', { headers: { cookie: `theme=dark; ${cookie}` } })).text()).toLowerCase()
    expect([heard.includes('theme=dark'), heard.includes('loaner-pass')]).toEqual([true, false])
    const { urls } = (await api('/api/v1/urls')).body
    expect(urls.find((one: { url: string }) => one.url === url)).toMatchObject({
      kind: 'port',
      title: 'port 8000 of echo-box',
      locked: true,
    })
  }, 120_000)
})
