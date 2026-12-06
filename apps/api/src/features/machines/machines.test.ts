import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../app.js'
import type { Driver } from '../../drivers/index.js'
import { unkernelDriver } from '../../drivers/unkernel/driver.js'
import { testDb } from '../../kit/index.js'
import { SAMPLE_SERVER } from '../ports/index.js'
import { mergeLabels } from './handlers.js'
import { expiryOf, reapAll, stopAllMachines } from './pool.js'

const freshApp = async (env: Record<string, string> = {}, drivers?: Driver[]) => {
  const app = await createApp({
    drivers,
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
  it('finds machines again by labels and name, and keeps a name to one running machine', async () => {
    const call = await freshApp()
    const make = (body: Record<string, unknown>) =>
      call<{ id: string; labels: Record<string, string>; detail?: string; existing?: string }>('/api/v1/machines', {
        method: 'POST',
        body: JSON.stringify(body),
      })
    const { body: web } = await make({ name: 'web', labels: { task: 'fix-login', agent: 'a1' } })
    await make({ labels: { task: 'fix-login', agent: 'a2' } })
    const ids = async (query: string) =>
      (
        await call<{ _embedded: { machines: { id: string }[] } }>(`/api/v1/machines?${query}`)
      ).body._embedded.machines.map((m) => m.id)
    expect(await ids('labels=task=fix-login,agent=a1')).toEqual([web.id])
    expect(await ids('labels=task=fix-login')).toHaveLength(2)
    expect(await ids('name=web')).toEqual([web.id])
    expect((await call('/api/v1/machines?labels=no-equals-sign')).res.status).toBe(400)

    const taken = await make({ name: 'web' })
    expect(taken.res.status).toBe(409)
    expect(taken.body).toMatchObject({ existing: web.id })
    expect(taken.body.detail).toContain('ifExists: "return"')
    const again = await make({ name: 'web', ifExists: 'return' })
    expect([again.res.status, again.body.id]).toEqual([200, web.id])

    // A deleted machine's name is free again
    await call(`/api/v1/machines/${web.id}`, { method: 'DELETE' })
    expect((await make({ name: 'web' })).res.status).toBe(201)
  }, 60_000)

  it('forks a machine into copies that each have its files, named and labelled, and says how many fit', async () => {
    const call = await freshApp({ MAX_MACHINES: '4' })
    const { body: source } = await call<{ id: string }>('/api/v1/machines', {
      method: 'POST',
      body: JSON.stringify({ labels: { task: 'fix' } }),
    })
    await call(`/api/v1/machines/${source.id}/files?path=~/state.txt`, {
      method: 'PUT',
      body: JSON.stringify({ content: 'before the fork\n' }),
    })
    const tooMany = await call<{ detail: string }>(`/api/v1/machines/${source.id}/fork`, {
      method: 'POST',
      body: JSON.stringify({ count: 4 }),
    })
    expect(tooMany.res.status).toBe(429)
    expect(tooMany.body.detail).toContain('Only 3 of the 4')
    const { res, body } = await call<{
      created: number
      forks: { machine: { id: string; name: string; forkedFrom: string; labels: Record<string, string> } }[]
    }>(`/api/v1/machines/${source.id}/fork`, {
      method: 'POST',
      body: JSON.stringify({ count: 3, name: 'try', labels: { attempt: 'yes' } }),
    })
    expect([res.status, body.created]).toEqual([201, 3])
    expect(body.forks.map((slot) => slot.machine.name)).toEqual(['try-1', 'try-2', 'try-3'])
    expect(body.forks.map((slot) => (slot as unknown as { id: string }).id)).toEqual(
      body.forks.map((slot) => slot.machine.id),
    )
    for (const { machine } of body.forks) {
      expect(machine).toMatchObject({ forkedFrom: source.id, labels: { task: 'fix', attempt: 'yes' } })
      const { body: file } = await call<{ content: string }>(`/api/v1/machines/${machine.id}/files?path=~/state.txt`)
      expect(file.content).toBe('before the fork\n')
    }
    // Each copy is on its own from now on
    await call(`/api/v1/machines/${body.forks[0]!.machine.id}/files?path=~/state.txt`, {
      method: 'PUT',
      body: JSON.stringify({ content: 'changed in one copy\n' }),
    })
    const { body: other } = await call<{ content: string }>(
      `/api/v1/machines/${body.forks[1]!.machine.id}/files?path=~/state.txt`,
    )
    expect(other.content).toBe('before the fork\n')
    // The copies are found again by their source
    const { body: copies } = await call<{ _embedded: { machines: { id: string }[] } }>(
      `/api/v1/machines?forkedFrom=${source.id}&status=running`,
    )
    expect(copies._embedded.machines.map((m) => m.id).sort()).toEqual(body.forks.map((slot) => slot.machine.id).sort())
    // The feed says where the fork's time went
    const { body: feed } = await call<{ events: { type: string; data: Record<string, unknown> }[] }>(
      `/api/v1/events?machine=${source.id}`,
    )
    expect(feed.events.find((event) => event.type === 'machine.forked')?.data).toMatchObject({
      savedMs: expect.any(Number),
      bootMs: [expect.any(Number), expect.any(Number), expect.any(Number)],
    })
  }, 90_000)

  it('runs a different command on each copy in the same call, and answers each one’s result', async () => {
    const call = await freshApp({ MAX_MACHINES: '4' })
    const { body: source } = await call<{ id: string }>('/api/v1/machines', { method: 'POST', body: '{}' })
    await call(`/api/v1/machines/${source.id}/files?path=~/app/calc.sh`, {
      method: 'PUT',
      body: JSON.stringify({ content: 'echo $((2 - 3))\n' }),
    })
    const { res, body } = await call<{
      created: number
      passed: string[]
      forks: { id: string; command: { status: string; exitCode: number; output: { tail: string } } }[]
    }>(`/api/v1/machines/${source.id}/fork`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'fix',
        cwd: '~/app',
        commands: [
          "sed -i 's/2 - 3/2 + 3/' calc.sh && sh calc.sh",
          "sed -i 's/2 - 3/3 - 2/' calc.sh && sh calc.sh",
          'exit 4',
        ],
      }),
    })
    expect([res.status, body.created]).toEqual([201, 3])
    expect(body.passed).toEqual([body.forks[0]!.id, body.forks[1]!.id])
    expect(body.forks.map((slot) => [slot.command.status, slot.command.exitCode, slot.command.output.tail])).toEqual([
      ['done', 0, '5\n'],
      ['done', 0, '1\n'],
      ['done', 4, ''],
    ])
    const mismatch = await call<{ detail: string }>(`/api/v1/machines/${source.id}/fork`, {
      method: 'POST',
      body: JSON.stringify({ count: 2, commands: ['true'] }),
    })
    expect(mismatch.res.status).toBe(400)
    expect(JSON.stringify(mismatch.body)).toContain('count and commands disagree')
  }, 90_000)

  it('changes labels, name and idle time with PATCH, leaving what it doesn’t name', async () => {
    const call = await freshApp()
    const { body } = await call<{ id: string }>('/api/v1/machines', {
      method: 'POST',
      body: JSON.stringify({ labels: { keep: 'me', drop: 'me' }, ttlMinutes: 5 }),
    })
    const { res, body: changed } = await call<{
      labels: Record<string, string>
      ttlMinutes: number
      expiresInSeconds: number
      name: string
    }>(`/api/v1/machines/${body.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'renamed', labels: { drop: null, add: 'new' }, ttlMinutes: 240 }),
    })
    expect(res.status).toBe(200)
    expect(changed).toMatchObject({ name: 'renamed', labels: { keep: 'me', add: 'new' }, ttlMinutes: 240 })
    expect(changed.expiresInSeconds).toBeGreaterThan(239 * 60)
    await call(`/api/v1/machines/${body.id}`, { method: 'DELETE' })
    expect(
      (await call(`/api/v1/machines/${body.id}`, { method: 'PATCH', body: JSON.stringify({ ttlMinutes: 10 }) })).res
        .status,
    ).toBe(410)
  }, 30_000)

  it('warns five minutes before an idle stop, or a quarter of a short ttl', () => {
    const at = '2026-01-01T00:00:00.000Z'
    expect(expiryOf({ lastActiveAt: at, ttlMinutes: 120 })).toEqual({
      expiresAt: Date.parse(at) + 120 * 60_000,
      warnAt: Date.parse(at) + 115 * 60_000,
    })
    expect(expiryOf({ lastActiveAt: at, ttlMinutes: 4 }).warnAt).toBe(Date.parse(at) + 3 * 60_000)
  })

  describe('idle time', () => {
    afterEach(() => vi.useRealTimers())
    const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000)
    type Machine = { id: string; status: string; createdAt: string; lastActiveAt: string; endReason?: string }

    it('starts its idle clock again on every use, and stops it only once unused for its ttl', async () => {
      const call = await freshApp()
      const { body: made } = await call<Machine>('/api/v1/machines', {
        method: 'POST',
        body: JSON.stringify({ ttlMinutes: 15 }),
      })
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
      minutes(10)
      const run = await call(`/api/v1/machines/${made.id}/commands`, {
        method: 'POST',
        body: JSON.stringify({ cmd: 'true', wait: 10 }),
      })
      expect(run.res.status).toBe(201)
      const used = (await call<Machine>(`/api/v1/machines/${made.id}`)).body
      expect(Date.parse(used.lastActiveAt) - Date.parse(made.createdAt)).toBeGreaterThanOrEqual(10 * 60_000)

      minutes(10)
      await reapAll()
      expect((await call<Machine>(`/api/v1/machines/${made.id}`)).body.status).toBe('running')

      minutes(10)
      await reapAll()
      const ended = (await call<Machine>(`/api/v1/machines/${made.id}`)).body
      expect(ended).toMatchObject({ status: 'stopped', endReason: 'idle for 15 minutes' })
    }, 60_000)

    it('keeps a machine whose command is still running, however long it runs', async () => {
      const call = await freshApp()
      const { body: made } = await call<Machine>('/api/v1/machines', {
        method: 'POST',
        body: JSON.stringify({ ttlMinutes: 1 }),
      })
      const { body: server } = await call<{ id: string }>(`/api/v1/machines/${made.id}/commands`, {
        method: 'POST',
        body: JSON.stringify({ cmd: 'sleep 600', timeoutSeconds: 0, wait: 0 }),
      })
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
      minutes(30)
      await reapAll()
      expect((await call<Machine>(`/api/v1/machines/${made.id}`)).body.status).toBe('running')

      await call(`/api/v1/commands/${server.id}/signal`, { method: 'POST', body: JSON.stringify({ signal: 'KILL' }) })
      minutes(2)
      await reapAll()
      expect((await call<Machine>(`/api/v1/machines/${made.id}`)).body.status).toBe('stopped')
    }, 60_000)
  })

  it('merges a label change: null removes, others stay, and it refuses more than 20', () => {
    expect(mergeLabels({ a: '1', b: '2' }, { b: null, c: '3' })).toEqual({ a: '1', c: '3' })
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, 'v']))
    expect(() => mergeLabels({}, many)).toThrow('at most 20 labels')
  })

  it('makes a running machine, shows its memory, and stops it on delete', async () => {
    const call = await freshApp()
    const { res, body } = await call<{ id: string; status: string }>('/api/v1/machines', {
      method: 'POST',
      body: JSON.stringify({ name: 'one' }),
    })
    expect([res.status, body.status]).toEqual([201, 'running'])
    const { body: one } = await call<{ memory: { totalMiB: number } }>(`/api/v1/machines/${body.id}`)
    expect(one.memory.totalMiB).toBeGreaterThan(100)
    // Two at once (a delete during the disk check's stop, say): each answers once it has stopped, not while it stops
    const deletes = await Promise.all(
      [1, 2].map(async () => (await call(`/api/v1/machines/${body.id}`, { method: 'DELETE' })).body),
    )
    for (const answer of deletes)
      expect(answer).toMatchObject({ status: 'stopped', stopReason: 'requested', endReason: 'deleted' })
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

describe('runtimes', () => {
  it('shows what runs a machine and what it can do, and refuses what it can’t', async () => {
    const plain = await freshApp()
    const { body: wasm } = await plain<{ id: string; runtime: string; capabilities: object }>('/api/v1/machines', {
      method: 'POST',
      body: '{}',
    })
    expect(wasm).toMatchObject({
      runtime: 'wasm',
      capabilities: {
        runtime: 'wasm',
        fork: 'memory',
        snapshots: 'memory',
        liveNetwork: true,
        console: true,
        arch: 'aarch64',
        kernel: 'own',
        fuse: true,
      },
    })
    const uname = await plain<{ output: { tail: string } }>(`/api/v1/machines/${wasm.id}/commands`, {
      method: 'POST',
      body: JSON.stringify({ cmd: 'uname -m', wait: 20 }),
    })
    expect(uname.body.output.tail).toBe('aarch64\n')
    await plain(`/api/v1/machines/${wasm.id}`, { method: 'DELETE' })

    // A driver that can't save or change rules live: its machines say so, and those calls are 409s
    const base = unkernelDriver()
    const limited: Driver = {
      ...base,
      capabilities: { ...base.capabilities, fork: 'none', snapshots: 'none', liveNetwork: false },
      boot: async (spec) => Object.assign(await base.boot(spec), { setNetwork: undefined }),
    }
    const call = await freshApp({}, [limited])
    const { body: machine } = await call<{ id: string; capabilities: { fork: string } }>('/api/v1/machines', {
      method: 'POST',
      body: '{}',
    })
    expect(machine.capabilities.fork).toBe('none')
    const refused = await Promise.all([
      call(`/api/v1/machines/${machine.id}/fork`, { method: 'POST', body: '{"count": 2}' }),
      call(`/api/v1/machines/${machine.id}/snapshots`, { method: 'POST', body: '{"name": "ready"}' }),
      call(`/api/v1/machines/${machine.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ network: { mode: 'allowlist', allow: ['deb.debian.org'] } }),
      }),
    ])
    expect(refused.map(({ res }) => res.status)).toEqual([409, 409, 409])
    expect(refused.map(({ body }) => (body as { detail: string }).detail)).toEqual([
      expect.stringContaining('can’t be forked'),
      expect.stringContaining('can’t be saved'),
      expect.stringContaining('can’t change its network rules'),
    ])
    await call(`/api/v1/machines/${machine.id}`, { method: 'DELETE' })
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
    // The port's own wait answers the moment the server listens, however slow the machine is
    const listening = await call<{ listening: boolean }>(`/api/v1/machines/${m.id}/ports/8000?wait=25`)
    expect(listening.body.listening).toBe(true)
    expect(
      (await call(`/api/v1/machines/${m.id}/ports/8000/fetch`, { method: 'POST', body: JSON.stringify({ path: '/' }) }))
        .body,
    ).toMatchObject({ status: 200, body: 'hello\n' })
  }, 30_000)
})
