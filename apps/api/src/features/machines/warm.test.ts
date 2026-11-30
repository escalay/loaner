/**
 * Warm machines (WARM_MACHINES): booted ahead, taken by a plain create without a boot, replaced behind it, given up to
 * a boot that needs their slot, and kept when a create is refused before it takes one.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.js'
import type { Driver } from '../../drivers/index.js'
import { unkernelDriver } from '../../drivers/unkernel/driver.js'
import { testDb } from '../../kit/index.js'
import { stopAllMachines } from './pool.js'

/** The wasm driver, counting the boots it finished. */
const counted = () => {
  const real = unkernelDriver()
  const state = { boots: 0 }
  const driver: Driver = {
    ...real,
    boot: async (spec) => {
      const guest = await real.boot(spec)
      state.boots++
      return guest
    },
  }
  return { driver, state }
}

const until = async (check: () => boolean, ms = 60_000) => {
  for (const start = Date.now(); !check();) {
    if (Date.now() - start > ms) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  // A booted guest joins the warm set once it answers an exec
  await new Promise((resolve) => setTimeout(resolve, 1500))
}

const appWith = async (env: Record<string, string>) => {
  const { driver, state } = counted()
  const app = await createApp({
    drivers: [driver],
    db: await testDb(),
    env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'warm-')), MACHINE_MEMORY_MIB: '256', ...env },
  })
  const call = async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const res = await app.request(path, {
      method: init.method ?? 'GET',
      headers: { 'content-type': 'application/json' },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    })
    return { status: res.status, body: (res.status === 204 ? {} : await res.json()) as Record<string, any> }
  }
  return { call, state }
}

afterAll(() => stopAllMachines('the test ended'), 60_000)

describe('warm machines', () => {
  it('are taken by a plain create without a boot, work, and are replaced behind it', async () => {
    const { call, state } = await appWith({ WARM_MACHINES: '1' })
    await until(() => state.boots === 1)
    const made = await call('/api/v1/machines', { method: 'POST', body: { name: 'quick', labels: { by: 'warm' } } })
    expect(made.status).toBe(201)
    expect(made.body).toMatchObject({ name: 'quick', labels: { by: 'warm' }, status: 'running' })
    // Taken, not booted: the next boot is its replacement
    expect(state.boots).toBe(1)
    const ran = await call(`/api/v1/machines/${made.body.id}/commands`, { method: 'POST', body: { cmd: 'echo warm' } })
    expect(ran.body).toMatchObject({ exitCode: 0 })
    await until(() => state.boots === 2)
  }, 180_000)

  it('take the caller’s network rules, and stay warm when a create is refused first', async () => {
    const { call, state } = await appWith({ WARM_MACHINES: '1' })
    await until(() => state.boots === 1)
    const first = await call('/api/v1/machines', { method: 'POST', body: { name: 'one' } })
    await until(() => state.boots === 2)
    // Refused before it takes the warm one: the name is in use, so the warm machine waits for the next create
    const clash = await call('/api/v1/machines', { method: 'POST', body: { name: 'one' } })
    expect(clash.status).toBe(409)
    const locked = await call('/api/v1/machines', {
      method: 'POST',
      body: { network: { mode: 'allowlist', allow: ['deb.debian.org'] } },
    })
    expect(locked.status).toBe(201)
    expect(state.boots).toBe(2)
    expect((await call(`/api/v1/machines/${locked.body.id}/network`)).body.network).toMatchObject({
      mode: 'allowlist',
      allow: ['deb.debian.org'],
    })
    await call(`/api/v1/machines/${first.body.id}`, { method: 'DELETE' })
  }, 240_000)

  it('give their slot up to a boot that needs it', async () => {
    const { call, state } = await appWith({ WARM_MACHINES: '1', MAX_MACHINES: '1' })
    await until(() => state.boots === 1)
    // Not a plain create (more memory), so it boots: the warm machine makes room instead of a 429
    const big = await call('/api/v1/machines', { method: 'POST', body: { memoryMiB: 384 } })
    expect(big.status).toBe(201)
    expect(state.boots).toBe(2)
  }, 180_000)
})
