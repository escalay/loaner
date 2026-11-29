import { expect, it } from 'vitest'
import type { Machine, MachineEvent } from './machine.ts'

/**
 * What every Machine adapter must do, whatever hosts it. A new adapter passes these
 * before anything is built on it. `make` may return the same machine each time.
 */
export const machineContract = (make: () => Promise<Machine>, opts: { timeoutMs?: number } = {}) => {
  const slow = opts.timeoutMs ?? 5_000

  it('returns what a command printed and its exit code', async () => {
    const machine = await make()
    expect(await machine.run('echo hello')).toMatchObject({ output: 'hello', exitCode: 0, timedOut: false })
  }, slow)

  it('reports a failing command’s exit code', async () => {
    const machine = await make()
    expect((await machine.run('exit 3')).exitCode).toBe(3)
  }, slow)

  it('interrupts a command that runs past its timeout', async () => {
    const machine = await make()
    expect(await machine.run('sleep 30', { timeoutMs: 1_000 })).toMatchObject({ timedOut: true, exitCode: null })
    expect((await machine.run('echo after')).output).toBe('after')
  }, slow + 10_000)

  it('tells listeners when a run starts and ends', async () => {
    const machine = await make()
    const seen: MachineEvent['type'][] = []
    const off = machine.on((event) => seen.push(event.type))
    await machine.run('true')
    off()
    expect(seen).toEqual(['run.start', 'run.end'])
  }, slow)
}
