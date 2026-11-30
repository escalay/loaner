/**
 * Machines over two engines: this box's and the one MULTI_ENGINE names (`tcp://127.0.0.1:23750`, a docker:dind, say).
 * New machines spread over both, a fork stays on its source's engine, a restart adopts each machine on its own engine
 * however the list is ordered, and a dead engine's machines are lost while new ones go to the other. Opt-in, since a fresh engine builds the images first (a minute).
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Docker from 'dockerode'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { dockerDriver, enginesFrom } from '../src/drivers/docker/driver.js'
import { stopAllMachines } from '../src/features/machines/pool.js'
import { machinesRepo } from '../src/features/machines/repo.js'
import { testDb, type Db } from '../src/kit/index.js'

const SECOND = process.env.MULTI_ENGINE
const NAMESPACE = 'machines-api-engines'

type Json = Record<string, any>
const server = async (db: Awaited<ReturnType<typeof testDb>>, stateDir: string, hosts: string) => {
  const app = await createApp({
    db,
    env: { STATE_DIR: stateDir, MACHINE_MEMORY_MIB: '256' },
    drivers: [dockerDriver({ engines: enginesFrom(hosts), namespace: NAMESPACE })],
  })
  return async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const res = await app.request(path, {
      method: init.method ?? 'GET',
      headers: { 'content-type': 'application/json' },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    })
    return (res.status === 204 ? {} : await res.json()) as Json
  }
}

/** Which engine runs a machine: the one whose containers include it (its handle, in the database, says which id). */
const engineRunning = async (db: Db, engines: Docker[], machine: Json) => {
  const handle = (await machinesRepo(db).get(machine.id as string))!.handle!
  for (const [index, engine] of engines.entries()) {
    const found = await engine.listContainers({ filters: { label: [`${NAMESPACE}.guest=${handle.split('.')[1]}`] } })
    if (found.length) return index
  }
  return -1
}

describe.skipIf(!SECOND)('two engines', () => {
  afterAll(() => stopAllMachines('the test ended'), 120_000)

  it('spreads machines, keeps forks with their source, survives a dead engine and a restart', async () => {
    const db = await testDb()
    const stateDir = mkdtempSync(join(tmpdir(), 'engines-'))
    const hosts = `unix:///var/run/docker.sock,${SECOND}`
    const engines = enginesFrom(hosts)
    const call = await server(db, stateDir, hosts)
    const made = await Promise.all(
      [1, 2, 3, 4].map(() => call('/api/v1/machines', { method: 'POST', body: { labels: { run: 'engines' } } })),
    )
    expect(made.map((machine) => machine.status)).toEqual(['running', 'running', 'running', 'running'])
    const placed = await Promise.all(made.map((machine) => engineRunning(db, engines, machine)))
    expect(placed.filter((index) => index === 0)).toHaveLength(2)
    expect(placed.filter((index) => index === 1)).toHaveLength(2)

    const source = made[placed.indexOf(1)]!
    await call(`/api/v1/machines/${source.id}/files?path=~/where.txt`, {
      method: 'PUT',
      body: { content: 'engine two\n' },
    })
    const forked = await call(`/api/v1/machines/${source.id}/fork`, {
      method: 'POST',
      body: { commands: ['cat ~/where.txt'] },
    })
    expect(forked.forks[0].command.output.tail).toBe('engine two\n')
    expect(await engineRunning(db, engines, forked.forks[0].machine)).toBe(1)

    await stopAllMachines('the server stopped', { keepAdoptable: true })
    // The same engines, listed the other way round: each machine is still found on its own
    const reordered = await server(db, stateDir, `${SECOND},unix:///var/run/docker.sock`)
    for (const machine of made) expect((await reordered(`/api/v1/machines/${machine.id}`)).status).toBe('running')
    expect(
      (
        await reordered(`/api/v1/machines/${source.id}/commands`, {
          method: 'POST',
          body: { cmd: 'cat ~/where.txt', wait: 25 },
        })
      ).output.tail,
    ).toBe('engine two\n')

    await stopAllMachines('the server stopped', { keepAdoptable: true })
    // Engine two's address now points at nothing: its machines can't be adopted, and new ones all go to engine one
    const after = await server(db, stateDir, `unix:///var/run/docker.sock,tcp://127.0.0.1:9`)
    for (const [index, machine] of made.entries())
      expect((await after(`/api/v1/machines/${machine.id}`)).status).toBe(placed[index] === 0 ? 'running' : 'lost')
    const fresh = await after('/api/v1/machines', { method: 'POST', body: {} })
    expect([fresh.status, await engineRunning(db, engines, fresh)]).toEqual(['running', 0])
    // What the dead engine kept running is its own to clear: here, the test's
    for (const one of await engines[1]!.listContainers({ all: true, filters: { label: [`${NAMESPACE}.guest`] } }))
      await engines[1]!.getContainer(one.Id).remove({ force: true })
  }, 600_000)
})
