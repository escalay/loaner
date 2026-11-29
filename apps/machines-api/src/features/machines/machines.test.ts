import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.js'
import { testDb } from '../../kit/index.js'
import { SAMPLE_SERVER } from '../ports/index.js'
import { stopAllMachines } from './pool.js'

const freshApp = async (env: Record<string, string> = {}) => {
  const app = await createApp({
    db: await testDb(),
    env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'machines-')), MACHINE_MEMORY_MIB: '256', ...env },
  })
  return async <T = Record<string, unknown>>(path: string, init: RequestInit = {}) => {
    const res = await app.request(path, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init.headers as Record<string, string>) },
    })
    return { res, body: (res.status === 204 ? null : await res.json()) as T }
  }
}

afterAll(() => stopAllMachines('the test ended'), 60_000)

describe('machines', () => {
  it('makes a running machine, shows its memory, and stops it on delete', async () => {
    const call = await freshApp()
    const { res, body } = await call<{ id: string; status: string }>('/api/v1/machines', {
      method: 'POST',
      body: JSON.stringify({ name: 'one' }),
    })
    expect([res.status, body.status]).toEqual([201, 'running'])
    const { body: one } = await call<{ memory: { totalMiB: number } }>(`/api/v1/machines/${body.id}`)
    expect(one.memory.totalMiB).toBeGreaterThan(100)
    expect((await call(`/api/v1/machines/${body.id}`, { method: 'DELETE' })).body).toMatchObject({
      status: 'stopped',
      stopReason: 'requested',
      endReason: 'deleted',
    })
    const { body: feed } = await call<{ events: { type: string; data: { stopReason?: string } }[] }>(
      `/api/v1/events?machine=${body.id}`,
    )
    expect(feed.events.map((event) => event.type)).toEqual([
      'machine.created',
      'machine.running',
      'machine.stopping',
      'machine.stopped',
    ])
    expect(feed.events.at(-1)?.data.stopReason).toBe('requested')
    const { res: gone, body: problem } = await call<{ detail: string }>(`/api/v1/machines/${body.id}/commands`, {
      method: 'POST',
      body: JSON.stringify({ cmd: 'true' }),
    })
    expect(gone.status).toBe(410)
    expect(problem.detail).toContain('stopped: deleted')
  }, 30_000)

  it('refuses a machine past the limit, says which to delete, and when to retry', async () => {
    const call = await freshApp({ MAX_MACHINES: '1' })
    await call('/api/v1/machines', { method: 'POST', body: '{}' })
    const { res, body } = await call<{ detail: string }>('/api/v1/machines', { method: 'POST', body: '{}' })
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('60')
    expect(body.detail).toContain('DELETE /api/v1/machines/{id}')
  }, 30_000)

  it('starts copies of a saved machine with its files', async () => {
    const call = await freshApp()
    const { body: base } = await call<{ id: string }>('/api/v1/machines', { method: 'POST', body: '{}' })
    await call(`/api/v1/machines/${base.id}/files?path=~/tools/ready.txt`, {
      method: 'PUT',
      body: JSON.stringify({ content: 'installed\n' }),
    })
    const { body: snapshot } = await call<{ id: string; bytes: number }>(`/api/v1/machines/${base.id}/snapshots`, {
      method: 'POST',
      body: JSON.stringify({ name: 'base' }),
    })
    expect(snapshot.bytes).toBeGreaterThan(0)
    for (const _ of [1, 2]) {
      const { body: copy } = await call<{ id: string; fromSnapshot: string }>('/api/v1/machines', {
        method: 'POST',
        body: JSON.stringify({ fromSnapshot: snapshot.id }),
      })
      expect(copy.fromSnapshot).toBe(snapshot.id)
      expect((await call(`/api/v1/machines/${copy.id}/files?path=~/tools/ready.txt`)).body).toMatchObject({
        content: 'installed\n',
      })
    }
  }, 60_000)
})

describe('files and ports', () => {
  it('round-trips a binary file as base64 and lists folders first', async () => {
    const call = await freshApp()
    const { body: m } = await call<{ id: string }>('/api/v1/machines', { method: 'POST', body: '{}' })
    const binary = Buffer.from([0, 1, 2, 255, 254]).toString('base64')
    await call(`/api/v1/machines/${m.id}/files?path=~/data/blob.bin`, {
      method: 'PUT',
      body: JSON.stringify({ content: binary, encoding: 'base64' }),
    })
    expect((await call(`/api/v1/machines/${m.id}/files?path=~/data/blob.bin`)).body).toMatchObject({
      encoding: 'base64',
      content: binary,
      bytes: 5,
      path: '/home/user/data/blob.bin',
    })
    const { body: dir } = await call<{ entries: Array<{ name: string; type: string }> }>(
      `/api/v1/machines/${m.id}/dir?path=~`,
    )
    expect(dir.entries[0]).toMatchObject({ name: 'data', type: 'dir' })
    const { res } = await call(`/api/v1/machines/${m.id}/files?path=~/nope.txt`)
    expect(res.status).toBe(404)
  }, 30_000)

  it('reaches a server inside the machine, and says when nothing listens', async () => {
    const call = await freshApp()
    const { body: m } = await call<{ id: string }>('/api/v1/machines', { method: 'POST', body: '{}' })
    const closed = await call<{ detail: string }>(`/api/v1/machines/${m.id}/ports/8000/fetch`, {
      method: 'POST',
      body: '{}',
    })
    expect(closed.res.status).toBe(409)
    expect(closed.body.detail).toContain('Nothing listens on port 8000')
    await call(`/api/v1/machines/${m.id}/commands`, {
      method: 'POST',
      body: JSON.stringify({ cmd: SAMPLE_SERVER, timeoutSeconds: 0, wait: 0 }),
    })
    await new Promise((resolve) => setTimeout(resolve, 800))
    expect(
      (await call(`/api/v1/machines/${m.id}/ports/8000/fetch`, { method: 'POST', body: JSON.stringify({ path: '/' }) }))
        .body,
    ).toMatchObject({ status: 200, body: 'hello\n' })
  }, 30_000)
})
