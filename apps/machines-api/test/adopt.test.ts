/**
 * Containers outlive the API: a server that stops leaves them running, and the next one, on the same database,
 * adopts them again with their files and network rules. A wasm machine, which lives in the process, ends with it.
 * Anything an earlier run left that no row names is cleared. Needs a Docker engine; skipped without one.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Docker from 'dockerode'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { dockerDriver } from '../src/drivers/docker/driver.js'
import { unkernelDriver } from '../src/drivers/unkernel/driver.js'
import { stopAllMachines } from '../src/features/machines/pool.js'
import { testDb } from '../src/kit/index.js'

const docker = new Docker()
const engine = await docker
  .ping()
  .then(() => true)
  .catch(() => false)
const NAMESPACE = 'machines-api-adopt'

type Json = Record<string, any>
const server = async (db: Awaited<ReturnType<typeof testDb>>, stateDir: string) => {
  const app = await createApp({
    db,
    env: { STATE_DIR: stateDir, MACHINE_MEMORY_MIB: '256' },
    drivers: [dockerDriver({ namespace: NAMESPACE }), unkernelDriver()],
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

describe.skipIf(!engine)('a restart', () => {
  afterAll(() => stopAllMachines('the test ended'), 60_000)

  it('keeps container machines, adopts them again, and clears what nobody owns', async () => {
    const db = await testDb()
    const stateDir = mkdtempSync(join(tmpdir(), 'adopt-'))
    const before = await server(db, stateDir)
    const box = await before('/api/v1/machines', {
      method: 'POST',
      body: { name: 'survivor', network: { mode: 'allowlist', allow: ['example.com'] } },
    })
    expect(box).toMatchObject({ status: 'running', runtime: 'container' })
    const wasm = await before('/api/v1/machines', { method: 'POST', body: { runtime: 'wasm' } })
    await before(`/api/v1/machines/${box.id}/files?path=~/kept.txt`, {
      method: 'PUT',
      body: { content: 'still here\n' },
    })
    // A container from an earlier run that no machine row names
    const [made] = await docker.listContainers({ filters: { label: [`${NAMESPACE}.guest`] } })
    const stray = await docker.createContainer({
      name: `${NAMESPACE}-stray0000000000`,
      Image: made!.Image,
      Labels: { [`${NAMESPACE}.guest`]: 'stray0000000000' },
      HostConfig: { NetworkMode: 'none' },
    })
    await stray.start()

    await stopAllMachines('the server stopped', { keepAdoptable: true })
    const after = await server(db, stateDir)

    expect(await after(`/api/v1/machines/${box.id}`)).toMatchObject({ status: 'running', runtime: 'container' })
    expect(await after(`/api/v1/machines/${wasm.id}`)).toMatchObject({
      status: 'stopped',
      stopReason: 'server_shutdown',
    })
    const read = await after(`/api/v1/machines/${box.id}/commands`, {
      method: 'POST',
      body: { cmd: 'cat ~/kept.txt; curl -s -o /dev/null -w "%{http_code}" https://example.com/', wait: 25 },
    })
    expect(read).toMatchObject({ exitCode: 0, output: { tail: 'still here\n200' } })
    const { events } = await after('/api/v1/events?after=0&type=machine.adopted')
    expect(events.map((event: Json) => event.subject)).toContain(box.id)
    // The sweep runs beside startup: give it a moment
    let strays = 1
    for (let attempt = 0; attempt < 50 && strays; attempt++) {
      strays = (await docker.listContainers({ all: true, filters: { name: [`${NAMESPACE}-stray`] } })).length
      if (strays) await new Promise((resolve) => setTimeout(resolve, 200))
    }
    expect(strays).toBe(0)
  }, 180_000)
})
