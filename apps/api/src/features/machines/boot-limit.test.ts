/** A boot that hangs, as on a Docker engine that stopped answering: the caller hears of it, and its slot is free again. */
import { expect, it, vi } from 'vitest'
import type { Driver, Guest } from '../../drivers/index.js'
import { unkernelDriver } from '../../drivers/unkernel/driver.js'
import { createApp } from '../../app.js'
import { testDb } from '../../kit/index.js'
import { DEFAULT_LIMITS } from './pool.js'

it('gives up on a hung boot, frees its slot, and stops the machine if it comes after all', async () => {
  let arrive: (guest: Guest) => void = () => {}
  let stopped = 0
  // Ten minutes are not waited for: the limit's timer is kept here and rung by hand
  const limits: (() => void)[] = []
  const real = globalThis.setTimeout
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((ring: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== DEFAULT_LIMITS.bootMs) return real(ring, ms, ...rest)
    limits.push(ring)
    return real(() => undefined, 0)
  }) as typeof setTimeout)
  const driver: Driver = {
    ...unkernelDriver(),
    boot: () => new Promise<Guest>((resolve) => (arrive = resolve)),
  }
  const app = await createApp({
    db: await testDb(),
    drivers: [driver],
    env: { MAX_MACHINES: '1' },
  })
  const make = async () => {
    const heard = limits.length
    const asked = app.request('/api/v1/machines', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    await expect.poll(() => limits.length).toBeGreaterThan(heard)
    limits.at(-1)!()
    const answer = await asked
    return [answer.status, ((await answer.json()) as { detail: string }).detail] as const
  }
  expect(await make()).toEqual([503, expect.stringContaining('took more than 600 s')])
  arrive({ stop: () => void stopped++ } as unknown as Guest)
  await expect.poll(() => stopped).toBe(1)
  // With one slot in all, a second try gets as far as its own boot, not a 429
  expect((await make())[0]).toBe(503)
})
