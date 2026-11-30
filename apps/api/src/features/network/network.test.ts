import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.js'
import { testDb } from '../../kit/index.js'
import { stopAllMachines } from '../machines/pool.js'

const WGET = '/run/kw-lower/bin/busybox wget -q -T 10 -O - '
type Card = {
  id: string
  state: string
  exitCode: number
  output: { tail: string }
  networkDenials?: { host: string; allow: string }[]
}
let call: <T = Record<string, unknown>>(path: string, init?: RequestInit) => Promise<{ res: Response; body: T }>

beforeAll(async () => {
  const app = await createApp({
    db: await testDb(),
    env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'network-')), MACHINE_MEMORY_MIB: '256' },
  })
  call = async (path, init = {}) => {
    const res = await app.request(path, { ...init, headers: { 'content-type': 'application/json' } })
    return { res, body: (await res.json()) as never }
  }
})
afterAll(() => stopAllMachines('the test ended'), 60_000)

const machine = async (network?: object) =>
  (await call<{ id: string }>('/api/v1/machines', { method: 'POST', body: JSON.stringify(network ? { network } : {}) }))
    .body.id
const run = async (id: string, cmd: string) =>
  (await call<Card>(`/api/v1/machines/${id}/commands`, { method: 'POST', body: JSON.stringify({ cmd, wait: 25 }) }))
    .body

describe('network', () => {
  it('lets an open machine reach the internet but refuses cloud metadata, and says so on the command', async () => {
    const id = await machine()
    expect((await run(id, `${WGET} http://example.com | head -c 200`)).output.tail).toContain('Example Domain')
    const refused = await run(id, `${WGET} http://169.254.169.254/latest/meta-data/`)
    expect(refused.exitCode).not.toBe(0)
    expect(refused.networkDenials?.[0]).toMatchObject({ host: '169.254.169.254' })
    const { body } = await call<{ denied: { host: string; why: string }[] }>(`/api/v1/machines/${id}/network`)
    expect(body.denied.at(-1)?.why).toContain('metadata')
    const { body: feed } = await call<{ events: unknown[] }>(`/api/v1/events?machine=${id}&type=network.denied`)
    expect(feed.events).toHaveLength(1)
  }, 60_000)

  it('lets an allowlist machine reach only what it names, and takes new rules while it runs', async () => {
    const id = await machine({ mode: 'allowlist', allow: ['example.com'] })
    expect((await run(id, `${WGET} http://example.com | head -c 100`)).exitCode).toBe(0)
    const denied = await run(id, `${WGET} http://example.org`)
    expect(denied.networkDenials?.[0]?.allow).toContain('"example.org"')
    await call(`/api/v1/machines/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ network: { mode: 'allowlist', allow: ['example.com', 'example.org'] } }),
    })
    expect((await run(id, `${WGET} http://example.org | head -c 100`)).exitCode).toBe(0)
  }, 60_000)

  it('gives an off machine no network, and keeps it off', async () => {
    const id = await machine({ mode: 'off' })
    const offline = await run(id, 'grep -c eth0 /proc/net/dev; true')
    expect(offline.output.tail.trim()).toBe('0')
    const { res } = await call(`/api/v1/machines/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ network: { mode: 'open' } }),
    })
    expect(res.status).toBe(409)
    // Its snapshot has no network device: a copy with one can't start from it
    const { body: snapshot } = await call<{ id: string }>(`/api/v1/machines/${id}/snapshots`, {
      method: 'POST',
      body: JSON.stringify({ name: 'offline' }),
    })
    const copy = await call<{ detail: string }>('/api/v1/machines', {
      method: 'POST',
      body: JSON.stringify({ fromSnapshot: snapshot.id }),
    })
    expect(copy.res.status).toBe(400)
    expect(copy.body.detail).toContain('network mode off')
  }, 60_000)
})
