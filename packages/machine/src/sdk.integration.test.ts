import { createKernel, fetchDistro } from 'unkernel/node'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { machineContract } from './machine-contract.js'
import type { Machine } from './machine.js'
import { sdkMachine } from './sdk.js'

let vm: Awaited<ReturnType<typeof createKernel>>
let machine: Machine

beforeAll(async () => {
  vm = await createKernel({ distro: await fetchDistro('debian'), memoryMiB: 1024 })
  machine = sdkMachine(vm)
}, 180_000)

afterAll(async () => {
  await vm?.exec('poweroff', [], { user: 'root' }).catch(() => undefined)
})

describe('sdkMachine on a real Debian guest', () => {
  machineContract(async () => machine, { timeoutMs: 30_000 })

  it('writes, reads and lists files in the home folder', async () => {
    expect(await machine.writeFile('~/notes/a.txt', 'hello\nworld\n')).toMatchObject({ path: '/home/user/notes/a.txt', bytes: 12 })
    expect(await machine.readFile('~/notes/a.txt')).toBe('hello\nworld\n')
    expect(await machine.listDir('~/notes')).toContain('a.txt')
  }, 30_000)

  it('runs in the home folder as the distro user', async () => {
    expect((await machine.run('pwd; whoami')).output).toBe('/home/user\nuser')
  }, 30_000)
})
