import { describe, expect, it } from 'vitest'
import { desktopMachine, type DesktopHost } from './desktop.ts'
import type { MachineEvent } from './machine.ts'
import { machineContract } from './machine-contract.ts'

/** A pretend terminal: a typed line runs `respond`, then the prompt hook prints its marker. */
const fakeHost = (respond: (cmd: string) => { output: string; exitCode: number } | 'hang') => {
  let text = ''
  let marker = 0
  let hanging = false
  const exitLine = (code: number) => `[#${++marker} exit ${code}]\n~ ⇒ `
  const host: DesktopHost = {
    windows: {
      list: () => (text ? [{ n: 1, name: 'agent', state: 'open' }] : []),
      open: async () => {
        text = '~ ⇒ '
        return { n: 1 }
      },
      send: (_n, data) => {
        if (data === '\x03') {
          if (hanging) text += `^C\n${exitLine(130)}`
          hanging = false
          return
        }
        const cmd = data.replace(/\n$/, '')
        text += `${cmd}\n`
        if (cmd.includes('__kwa')) return void (text += exitLine(0))
        const result = respond(cmd)
        if (result === 'hang') return void (hanging = true)
        text += (result.output ? `${result.output}\n` : '') + exitLine(result.exitCode)
      },
      text: () => text,
    },
    ready: async () => ({ exec: async () => ({ stdout: '', stderr: '', exitCode: 0 }) }),
  }
  return host
}

describe('desktopMachine.run', () => {
  it('types the command into its tab and returns output and exit code', async () => {
    const machine = await desktopMachine(fakeHost((cmd) => ({ output: `ran ${cmd}`, exitCode: 0 })), { pollMs: 1 })
    expect(await machine.run('uname -a')).toMatchObject({ output: 'ran uname -a', exitCode: 0, timedOut: false })
  })

  it('keeps commands in order and reports failures', async () => {
    const machine = await desktopMachine(
      fakeHost((cmd) => (cmd === 'false' ? { output: '', exitCode: 1 } : { output: cmd, exitCode: 0 })),
      { pollMs: 1 },
    )
    const [a, b, c] = await Promise.all([machine.run('echo a'), machine.run('false'), machine.run('echo c')])
    expect([a.output, b.exitCode, c.output]).toEqual(['echo a', 1, 'echo c'])
  })

  it('interrupts a command that runs past its timeout', async () => {
    const machine = await desktopMachine(fakeHost(() => 'hang'), { pollMs: 1 })
    expect(await machine.run('sleep 999', { timeoutMs: 20 })).toMatchObject({ timedOut: true, exitCode: null })
  })

  it('tells listeners when a run starts and ends', async () => {
    const machine = await desktopMachine(fakeHost(() => ({ output: 'ok', exitCode: 0 })), { pollMs: 1 })
    const seen: MachineEvent['type'][] = []
    machine.on((event) => seen.push(event.type))
    await machine.run('true')
    expect(seen).toEqual(['run.start', 'run.end'])
  })
})

/** Just enough shell for the shared contract: echo, exit N, true, and a sleep that hangs. */
const tinyShell = (cmd: string) => {
  if (cmd.startsWith('sleep')) return 'hang' as const
  if (cmd.startsWith('echo ')) return { output: cmd.slice(5), exitCode: 0 }
  const exit = /^exit (\d+)$/.exec(cmd)
  return { output: '', exitCode: exit ? Number(exit[1]) : 0 }
}

describe('desktopMachine meets the machine contract', () => {
  machineContract(() => desktopMachine(fakeHost(tinyShell), { pollMs: 1 }))
})
