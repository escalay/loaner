import type { Machine } from '@unkernel-agent/machine'
import { describe, expect, it } from 'vitest'
import { toPiTools } from './pi.js'
import { machineTools } from './tools.js'

const machine: Machine = {
  id: 'test',
  run: async (cmd, opts) => ({ runId: 'r1', output: `ran ${cmd} within ${opts?.timeoutMs}`, exitCode: 0, timedOut: false }),
  readFile: async (path) => `contents of ${path}`,
  writeFile: async (path, content) => ({ path, bytes: content.length }),
  listDir: async (path) => `listing of ${path}`,
  on: () => () => {},
  stats: async () => {
    throw new Error('not used here')
  },
}

const piTool = (name: string) => toPiTools(machineTools(machine)).find((t) => t.name === name)!
const textOf = async (name: string, params: unknown) => (await piTool(name).execute('call-1', params)).content[0]?.text

describe('machine tools through the chat adapter', () => {
  it('runs a command with the default 60 s timeout and reports its exit code', async () => {
    expect(await textOf('run', { cmd: 'ls' })).toBe('exit code 0\n\nran ls within 60000')
  })

  it('lists the home folder when no path is given', async () => {
    expect(await textOf('list_dir', {})).toBe('listing of ~')
  })

  it('says how much it wrote', async () => {
    expect(await textOf('write_file', { path: '~/a.py', content: 'print(1)' })).toBe('wrote 8 bytes to ~/a.py')
  })

  it('rejects calls with missing arguments', async () => {
    await expect(piTool('read_file').execute('call-2', {})).rejects.toThrow()
  })

  it('publishes a JSON schema the model can read', () => {
    expect(piTool('run').parameters).toMatchObject({ type: 'object', required: ['cmd'] })
  })
})
