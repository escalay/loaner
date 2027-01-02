/**
 * Built-in templates (TEMPLATES_BUILTIN): built at start, seen by every key and deleted by none; built again when
 * their definition changed or their build failed; a template someone made under the same name keeps it.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.js'
import type { Driver } from '../../drivers/index.js'
import { hashApiKey, testDb, type Db } from '../../kit/index.js'
import { stopAllMachines } from '../machines/pool.js'
import { BUILTIN_TEMPLATES } from './builtin.js'
import { templatesRepo } from './repo.js'

/** A container runtime that builds templates at once, counting them, and boots nothing. */
const counting = () => {
  const state = { builds: 0 }
  const driver: Driver = {
    name: 'templates-only',
    capabilities: {
      runtime: 'container',
      fork: 'none',
      snapshots: 'none',
      liveNetwork: false,
      console: false,
      egress: 'proxy',
      diskQuota: false,
      templates: true,
      arch: 'x86_64',
      kernel: 'shared',
      fuse: false,
    },
    distros: ['debian'],
    template: async () => {
      state.builds++
      return { distro: 'debian' }
    },
    boot: async () => {
      throw new Error('this stand-in boots no machines')
    },
    stop: async () => undefined,
  }
  return { driver, state }
}

const ADMIN = 'admin-key'
const appOn = async (db: Db, builtins = 'node') => {
  const { driver, state } = counting()
  const app = await createApp({
    db,
    drivers: [driver],
    env: {
      STATE_DIR: mkdtempSync(join(tmpdir(), 'builtin-')),
      AUTH: 'keys',
      API_KEYS: `owner:${hashApiKey(ADMIN)}`,
      TEMPLATES_BUILTIN: builtins,
    },
  })
  const as =
    (key: string) =>
    async (path: string, init: { method?: string; body?: unknown } = {}) => {
      const res = await app.request(path, {
        method: init.method ?? 'GET',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      })
      return { status: res.status, body: (res.status === 204 ? {} : await res.json()) as Record<string, any> }
    }
  return { as, state }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

afterAll(() => stopAllMachines('the test ended'), 60_000)

describe('built-in templates', () => {
  it('are built at start, seen by an app key, and deleted by no one', async () => {
    const { as, state } = await appOn(await testDb())
    await settle()
    expect(state.builds).toBe(1)
    const owner = as(ADMIN)
    expect((await owner('/api/v1/templates/node')).body).toMatchObject({
      status: 'ready',
      builtin: true,
      distro: 'debian',
    })

    const agent = as((await owner('/api/keys', { method: 'POST', body: { name: 'agent' } })).body.key)
    expect((await agent('/api/v1/templates')).body._embedded.templates.map((t: { name: string }) => t.name)).toEqual([
      'node',
    ])
    expect((await agent('/api/v1/templates/node')).status).toBe(200)
    // An app key starts machines from it: the stand-in can't boot, so it gets as far as the boot (not a 404)
    expect((await agent('/api/v1/machines', { method: 'POST', body: { template: 'node' } })).status).toBe(503)
    for (const caller of [agent, owner]) {
      const refused = await caller('/api/v1/templates/node', { method: 'DELETE' })
      expect([refused.status, refused.body.detail]).toEqual([409, expect.stringContaining('TEMPLATES_BUILTIN')])
    }
    expect(
      (await agent('/api/v1/templates', { method: 'POST', body: { name: 'node', image: 'node:26' } })).status,
    ).toBe(409)
  })

  it('are waited for by a deploy that comes while they are being built', async () => {
    let finish = () => {}
    const { driver } = counting()
    const app = await createApp({
      db: await testDb(),
      drivers: [
        {
          ...driver,
          template: async () => {
            await new Promise<void>((resolve) => (finish = resolve))
            return { distro: 'debian' }
          },
        },
      ],
      env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'builtin-')), TEMPLATES_BUILTIN: 'node' },
    })
    const deployment = async () =>
      (await (await app.request('/api/v1/deployments/early')).json()) as { status: string; error: string | null }
    await app.request('/api/v1/deployments', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'early', git: { url: 'https://example.com/app.git' } }),
    })
    await settle()
    expect((await deployment()).status).toBe('building')
    finish()
    // Built: it goes on to the machine, which this stand-in can't boot
    await expect.poll(async () => (await deployment()).error, { timeout: 4_000 }).toContain('did not boot')
  })

  it('are built again when their definition changed or their build failed, and stay when ready', async () => {
    const db = await testDb()
    await appOn(db, '')
    const repo = templatesRepo(db)
    const row = {
      name: 'node',
      image: null,
      dockerfile: 'FROM node:20',
      status: 'ready' as const,
      error: null,
      distro: 'debian',
      owner: null,
      runtime: 'container',
      memoryMiB: null,
      builtin: true,
      createdAt: new Date().toISOString(),
      readyAt: new Date().toISOString(),
    }
    await repo.insert(row)
    const changed = await appOn(db)
    await settle()
    expect(changed.state.builds).toBe(1)
    expect(await repo.get('node')).toMatchObject({ status: 'ready', dockerfile: BUILTIN_TEMPLATES.node })

    const kept = await appOn(db)
    await settle()
    expect(kept.state.builds).toBe(0)

    await repo.update('node', { status: 'failed', error: 'the registry was down' })
    const retried = await appOn(db)
    await settle()
    expect(retried.state.builds).toBe(1)
    expect(await repo.get('node')).toMatchObject({ status: 'ready', error: null })
  })

  it('leave a template someone made under the same name alone', async () => {
    const db = await testDb()
    const first = await appOn(db, '')
    await first.as(ADMIN)('/api/v1/templates', { method: 'POST', body: { name: 'node', image: 'node:22' } })
    await settle()
    const second = await appOn(db)
    await settle()
    expect(second.state.builds).toBe(0)
    expect(await templatesRepo(db).get('node')).toMatchObject({ image: 'node:22', builtin: false })
  })
})
