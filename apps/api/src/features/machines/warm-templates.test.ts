/**
 * Warm machines from templates (WARM_TEMPLATES): booted from a template's current build, taken by a create from
 * that template without a boot, dropped when the template is built again or deleted, and held within MAX_MACHINES
 * with the default warm machines, giving their slots up to a boot that needs one.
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

/** The wasm driver dressed as a container runtime that builds templates at once, counting boots and stops. */
const dressed = () => {
  const real = unkernelDriver()
  const state = { boots: 0, templateBoots: 0, templateStops: 0, resized: [] as number[] }
  const driver: Driver = {
    ...real,
    capabilities: { ...real.capabilities, runtime: 'container', templates: true },
    template: async () => ({ distro: 'debian' }),
    boot: async ({ template, ...spec }) => {
      const guest = await real.boot(spec)
      state.boots++
      if (!template) return guest
      state.templateBoots++
      const stop = guest.stop.bind(guest)
      return Object.assign(guest, {
        stop: () => {
          state.templateStops++
          return stop()
        },
        // As a container's limit is changed live
        setMemory: async (memoryMiB: number) => void state.resized.push(memoryMiB),
      })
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
  const { driver, state } = dressed()
  const app = await createApp({
    drivers: [driver],
    db: await testDb(),
    env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'warm-templates-')), MACHINE_MEMORY_MIB: '256', ...env },
  })
  const call = async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const res = await app.request(path, {
      method: init.method ?? 'GET',
      headers: { 'content-type': 'application/json' },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    })
    return { status: res.status, body: (res.status === 204 ? {} : await res.json()) as Record<string, any> }
  }
  const template = async (name: string) => {
    await call('/api/v1/templates', { method: 'POST', body: { name, image: 'node:26-trixie-slim' } })
    for (let tries = 0; (await call(`/api/v1/templates/${name}`)).body.status !== 'ready' && tries < 50; tries++)
      await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return { call, state, template }
}

afterAll(() => stopAllMachines('the test ended'), 60_000)

describe('warm machines from templates', () => {
  it('are taken at another size too, resized as they are taken (a deployment’s build)', async () => {
    const { call, state, template } = await appWith({ WARM_TEMPLATES: 'big:1' })
    await template('big')
    await until(() => state.templateBoots === 1)
    const made = await call('/api/v1/machines', { method: 'POST', body: { template: 'big', memoryMiB: 1024 } })
    expect([made.status, made.body.memoryMiB]).toEqual([201, 1024])
    expect(state.resized).toEqual([1024])
    // Taken, not booted: the next template boot is its replacement
    await until(() => state.templateBoots === 2)
    await call(`/api/v1/machines/${made.body.id}`, { method: 'DELETE' })
  }, 120_000)

  it('are taken by a create from the template without a boot, and replaced behind it', async () => {
    const { call, state, template } = await appWith({ WARM_TEMPLATES: 'tpl:1' })
    await template('tpl')
    await until(() => state.templateBoots === 1)
    const made = await call('/api/v1/machines', { method: 'POST', body: { template: 'tpl', name: 'quick' } })
    expect(made.status).toBe(201)
    expect(made.body).toMatchObject({ template: 'tpl', name: 'quick', status: 'running' })
    // Taken, not booted: the next template boot is its replacement
    expect(state.templateBoots).toBe(1)
    expect(
      (await call(`/api/v1/machines/${made.body.id}/commands`, { method: 'POST', body: { cmd: 'echo warm' } })).body,
    ).toMatchObject({ exitCode: 0 })
    await until(() => state.templateBoots === 2)
  }, 180_000)

  it('go when their template is built again or deleted, and fill from the new build', async () => {
    const { call, state, template } = await appWith({ WARM_TEMPLATES: 'tpl:1' })
    await template('tpl')
    await until(() => state.templateBoots === 1)
    expect((await call('/api/v1/templates/tpl', { method: 'DELETE' })).status).toBe(204)
    await until(() => state.templateStops === 1)
    // Gone with its template: a create from a new build of the same name boots from that build
    await template('tpl')
    await until(() => state.templateBoots === 2)
    expect(state.templateStops).toBe(1)
  }, 180_000)

  it('stay within the limit with the default ones, and give their slot up to a boot that needs it', async () => {
    const { call, state, template } = await appWith({ WARM_MACHINES: '1', WARM_TEMPLATES: 'tpl:2', MAX_MACHINES: '2' })
    await template('tpl')
    await until(() => state.boots === 2)
    await new Promise((resolve) => setTimeout(resolve, 2000))
    // Two slots: the default one and one from the template, never a third
    expect(state.boots).toBe(2)
    expect(state.templateBoots).toBe(1)
    // Not a size a warm machine has, so it boots: a warm one makes room instead of a 429
    const big = await call('/api/v1/machines', { method: 'POST', body: { memoryMiB: 384 } })
    expect(big.status).toBe(201)
  }, 180_000)
})
