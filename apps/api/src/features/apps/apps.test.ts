import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.js'
import { testDb } from '../../kit/index.js'
import { stopAllMachines } from '../machines/pool.js'
import { buildCatalog, catalogSource } from '../../../scripts/recipes.js'
import { CATALOG } from './catalog.gen.js'

const freshApp = async (distro = 'debian') => {
  const app = await createApp({
    db: await testDb(),
    env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'apps-')), MACHINE_MEMORY_MIB: '512' },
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
  const machine = (await call<{ id: string }>('/api/v1/machines', { method: 'POST', body: JSON.stringify({ distro }) }))
    .body.id
  return { call, machine }
}

type Command = { id: string; state: string; exitCode: number | null; output: { tail: string } }

afterAll(() => stopAllMachines('the test ended'), 60_000)

describe('apps', () => {
  it('has the catalog unkernel’s recipes make now (run `pnpm recipes` after pulling unkernel)', async () => {
    expect(readFileSync(new URL('./catalog.gen.ts', import.meta.url), 'utf8')).toBe(catalogSource(await buildCatalog()))
  }, 30_000)

  it('lists unkernel’s headless recipes', async () => {
    const { call } = await freshApp()
    const { body } = await call<{ count: number; _embedded: { apps: Array<{ id: string; ports: number[] }> } }>(
      '/api/v1/apps',
    )
    expect(body.count).toBe(CATALOG.length)
    expect(body._embedded.apps.map((a) => a.id)).toEqual(
      expect.arrayContaining(['git', 'python', 'postgres', 'nginx', 'docker']),
    )
    expect(body._embedded.apps.find((a) => a.id === 'nginx')?.ports).toEqual([80])
  }, 30_000)

  it('installs an app with its files and run.sh, and the tool works after', async () => {
    const { call, machine } = await freshApp()
    const { res, body } = await call<Command>(`/api/v1/machines/${machine}/apps/sqlite`, {
      method: 'POST',
      body: JSON.stringify({ wait: 25 }),
    })
    const done = res.status === 202 ? (await call<Command>(`/api/v1/commands/${body.id}?wait=25`)).body : body
    expect(done).toMatchObject({ state: 'exited', exitCode: 0 })
    expect(done.output.tail).toContain('ready: SQLite')
    const check = await call<Command>(`/api/v1/machines/${machine}/commands`, {
      method: 'POST',
      body: JSON.stringify({ cmd: 'sqlite3 --version >/dev/null && ls ~/.apps/sqlite' }),
    })
    expect(check.body.exitCode).toBe(0)
    expect(check.body.output.tail).toContain('run.sh')
    // Again: what is installed is kept
    const again = await call<Command>(`/api/v1/machines/${machine}/apps/sqlite`, { method: 'POST', body: '{}' })
    expect(again.body.output.tail).toContain('already installed')
  }, 120_000)

  it('says which distro an app needs, and names the apps for an unknown one', async () => {
    const debianOnly = CATALOG.find((r) => r.packages.debian && !r.packages.alpine)
    const { call, machine } = await freshApp('alpine')
    expect(debianOnly?.id).toBe('docker')
    const { res, body } = await call<{ detail: string }>(`/api/v1/machines/${machine}/apps/${debianOnly!.id}`, {
      method: 'POST',
      body: '{}',
    })
    expect(res.status).toBe(409)
    expect(body.detail).toContain('debian')
    const unknown = await call<{ detail: string }>(`/api/v1/machines/${machine}/apps/nope`, {
      method: 'POST',
      body: '{}',
    })
    expect(unknown.res.status).toBe(404)
    expect(unknown.body.detail).toContain('python')
  }, 30_000)
})
