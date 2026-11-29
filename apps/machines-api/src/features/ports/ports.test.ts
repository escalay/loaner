import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.js'
import { testDb } from '../../kit/index.js'
import { stopAllMachines } from '../machines/pool.js'
import { SAMPLE_SERVER } from './index.js'

afterAll(() => stopAllMachines('the test ended'), 60_000)

describe('ports', () => {
  it('waits for a server that starts later, then lists it with its process', async () => {
    const app = await createApp({
      db: await testDb(),
      env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'ports-')), MACHINE_MEMORY_MIB: '256' },
    })
    const call = async <T>(path: string, init: RequestInit = {}) =>
      (await (await app.request(path, { ...init, headers: { 'content-type': 'application/json' } })).json()) as T
    const { id } = await call<{ id: string }>('/api/v1/machines', { method: 'POST', body: '{}' })
    const machine = `/api/v1/machines/${id}`
    expect(await call(`${machine}/ports/8000`)).toMatchObject({ listening: false })
    await call(`${machine}/commands`, {
      method: 'POST',
      body: JSON.stringify({ cmd: `sleep 1; ${SAMPLE_SERVER}`, timeoutSeconds: 60, wait: 0 }),
    })
    const started = Date.now()
    expect(await call(`${machine}/ports/8000?wait=10`)).toMatchObject({ port: 8000, listening: true })
    expect(Date.now() - started).toBeLessThan(5_000)
    const { ports } = await call<{ ports: { port: number; reachable: boolean; command: string | null }[] }>(
      `${machine}/ports`,
    )
    expect(ports).toContainEqual(expect.objectContaining({ port: 8000, reachable: true, command: 'busybox' }))
    const { events } = await call<{ events: { type: string; data: { port: number } }[] }>(
      `/api/v1/events?machine=${id}&type=port.opened`,
    )
    expect(events.map((event) => event.data.port)).toEqual([8000])
  }, 60_000)
})
