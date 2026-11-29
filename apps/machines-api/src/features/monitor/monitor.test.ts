import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.js'
import { testDb } from '../../kit/index.js'
import { stopAllMachines } from '../machines/pool.js'

const freshApp = async () => {
  const app = await createApp({
    db: await testDb(),
    env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'monitor-')), MACHINE_MEMORY_MIB: '256' },
  })
  const call = async <T = Record<string, unknown>>(path: string, init: RequestInit = {}) => {
    const res = await app.request(path, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init.headers as Record<string, string>) },
    })
    return {
      res,
      body: (await res
        .clone()
        .json()
        .catch(() => null)) as T,
    }
  }
  const machine = (await call<{ id: string }>('/api/v1/machines', { method: 'POST', body: '{}' })).body.id
  return { app, call, machine }
}

type Stats = {
  cpu: { busy: number; count: number }
  memory: { totalBytes: number }
  disks: Array<{ mount: string }>
  processes: Array<{ command: string; cpu: number }>
}

afterAll(() => stopAllMachines('the test ended'), 60_000)

describe('machine stats', () => {
  it('shows a busy process at the top, with CPU and memory', async () => {
    const { call, machine } = await freshApp()
    await call(`/api/v1/machines/${machine}/commands`, {
      method: 'POST',
      body: JSON.stringify({ cmd: 'while :; do :; done', wait: 0, timeoutSeconds: 30 }),
    })
    const { body } = await call<Stats>(`/api/v1/machines/${machine}/stats?processes=3`)
    expect(body.cpu.busy).toBeGreaterThan(0.5)
    expect(body.memory.totalBytes).toBeGreaterThan(100 * 1024 * 1024)
    expect(body.disks.map((d) => d.mount)).toContain('/')
    expect(body.processes).toHaveLength(3)
    expect(body.processes[0]).toMatchObject({ command: 'sh' })
    expect(body.processes[0]!.cpu).toBeGreaterThan(0.5)
  }, 30_000)

  it('streams stats events while the machine runs', async () => {
    const { app, machine } = await freshApp()
    const reader = (
      await app.request(`/api/v1/machines/${machine}/stats?interval=1`, { headers: { accept: 'text/event-stream' } })
    ).body!.getReader()
    let raw = ''
    while ((raw.match(/event: stats/g) ?? []).length < 2) raw += new TextDecoder().decode((await reader.read()).value)
    await reader.cancel()
    expect(raw).toContain('"processes"')
  }, 30_000)
})

describe('the console log', () => {
  it('has the boot and kernel messages, and stays readable after the machine ends', async () => {
    const { call, machine } = await freshApp()
    await call(`/api/v1/machines/${machine}/commands`, {
      method: 'POST',
      body: JSON.stringify({ cmd: 'echo "probe: kernel says hi" | sudo tee /dev/kmsg >/dev/null' }),
    })
    const { body: live } = await call<{ text: string }>(
      `/api/v1/machines/${machine}/console?offset=0&limit=1000000&wait=2`,
    )
    expect(live.text).toContain('probe: kernel says hi')
    await call(`/api/v1/machines/${machine}`, { method: 'DELETE' })
    const { body: after } = await call<{ text: string; eof: boolean }>(
      `/api/v1/machines/${machine}/console?offset=0&limit=1000000`,
    )
    expect(after.text).toContain('probe: kernel says hi')
    expect(after.eof).toBe(true)
  }, 30_000)
})
