import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.js'
import { hashApiKey, testDb } from '../../kit/index.js'
import { deployments } from '../deployments/schema.js'
import { stopAllMachines } from '../machines/pool.js'

afterAll(() => stopAllMachines('the test ended'), 60_000)

describe('access', () => {
  it('gives a made key only its own machines, within its policy', async () => {
    const admin = 'admin-key'
    const db = await testDb()
    const app = await createApp({
      db,
      env: {
        STATE_DIR: mkdtempSync(join(tmpdir(), 'access-')),
        MACHINE_MEMORY_MIB: '256',
        AUTH: 'keys',
        API_KEYS: `owner:${hashApiKey(admin)}`,
      },
    })
    const as =
      (key: string | null) =>
      async <T = Record<string, unknown>>(path: string, init: RequestInit = {}) => {
        const res = await app.request(path, {
          ...init,
          headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
        })
        return { res, body: (res.status === 204 ? null : await res.json()) as T }
      }
    const owner = as(admin)
    expect((await as(null)('/api/v1/machines')).res.status).toBe(401)

    const { body: made } = await owner<{ key: string }>('/api/keys', {
      method: 'POST',
      body: JSON.stringify({ name: 'agent-1' }),
    })
    const agent = as(made.key)
    // Only the deployment's keys set policies
    expect((await agent('/api/v1/key-policies/agent-1', { method: 'PUT', body: '{}' })).res.status).toBe(403)
    await owner('/api/v1/key-policies/agent-1', {
      method: 'PUT',
      body: JSON.stringify({ namePrefix: 'mcp-', maxMachines: 1, maxTtlMinutes: 30 }),
    })

    const { body: theirs } = await owner<{ id: string }>('/api/v1/machines', {
      method: 'POST',
      body: JSON.stringify({ name: 'owner-box' }),
    })
    const { res, body: mine } = await agent<{ id: string; name: string; owner: string }>('/api/v1/machines', {
      method: 'POST',
      body: '{}',
    })
    expect(res.status).toBe(201)
    expect(mine.name).toMatch(/^mcp-[a-z0-9]{6}$/)
    expect(mine.owner).toBe('agent-1')

    const refused = async (body: object, part: string) => {
      const { res: r, body: problem } = await agent<{ detail: string }>('/api/v1/machines', {
        method: 'POST',
        body: JSON.stringify(body),
      })
      expect(r.status).toBe(403)
      expect(problem.detail).toContain(part)
    }
    await refused({ name: 'mcp-two' }, 'at most 1 machines')
    await refused({ name: 'freeform' }, 'named mcp-…')
    await refused({ ttlMinutes: 600 }, 'at most 30 idle minutes')

    const { body: list } = await agent<{ _embedded: { machines: { id: string }[] } }>('/api/v1/machines')
    expect(list._embedded.machines.map((m) => m.id)).toEqual([mine.id])
    // Someone else's machine reads as missing, on every path under it
    expect((await agent(`/api/v1/machines/${theirs.id}`)).res.status).toBe(404)
    expect(
      (await agent(`/api/v1/machines/${theirs.id}/commands`, { method: 'POST', body: JSON.stringify({ cmd: 'true' }) }))
        .res.status,
    ).toBe(404)
    // By name too, and the 404 doesn't give its id away
    const byName = await agent<{ detail: string }>('/api/v1/machines/owner-box/commands', {
      method: 'POST',
      body: JSON.stringify({ cmd: 'true' }),
    })
    expect(byName.res.status).toBe(404)
    expect(byName.body.detail).not.toContain(theirs.id)
    expect(byName.body.detail).toContain('owner-box')
    const { res: ran, body: run } = await owner<{ machineId: string }>('/api/v1/machines/owner-box/commands', {
      method: 'POST',
      body: JSON.stringify({ cmd: 'true' }),
    })
    expect(ran.status).toBe(201)
    expect(run.machineId).toBe(theirs.id)
    expect((await agent(`/api/v1/machines/${theirs.id}/files?path=~`)).res.status).toBe(404)
    // Nor can it copy from someone else's machine into its own
    const copied = await agent<{ detail: string }>(`/api/v1/machines/${mine.id}/copy`, {
      method: 'POST',
      body: JSON.stringify({ from: theirs.id, path: '~' }),
    })
    expect([copied.res.status, copied.body.detail]).toEqual([404, expect.stringContaining('of yours')])
    // The owner still sees everything
    const { body: all } = await owner<{ _embedded: { machines: unknown[] } }>('/api/v1/machines')
    expect(all._embedded.machines).toHaveLength(2)
    // And the feed shows a key only its own machines
    const { body: feed } = await agent<{ events: { subject: string }[] }>('/api/v1/events?type=machine.created')
    expect(feed.events.map((event) => event.subject)).toEqual([mine.id])
    // A deployment's machine leaves the count: the key can't delete it
    const at = new Date().toISOString()
    await db.insert(deployments).values({
      name: 'held',
      createdAt: at,
      updatedAt: at,
      kind: 'app',
      owner: 'agent-1',
      status: 'ready',
      machineId: mine.id,
      source: { kind: 'machine', machine: mine.id, path: '~' } as never,
      env: {},
      commands: {},
    } as never)
    const { res: second, body: extra } = await agent<{ id: string }>('/api/v1/machines', { method: 'POST', body: '{}' })
    expect(second.status).toBe(201)
    await agent(`/api/v1/machines/${extra.id}`, { method: 'DELETE' })
  }, 60_000)
})
