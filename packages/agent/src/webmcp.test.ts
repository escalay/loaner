import type { Machine } from '@unkernel-agent/machine'
import { describe, expect, it } from 'vitest'
import { machineTools } from './tools.js'
import { publishWebMcp } from './webmcp.js'

const machine: Machine = {
  id: 'test',
  run: async (cmd) => ({ runId: 'r1', output: `ran ${cmd}`, exitCode: 0, timedOut: false }),
  readFile: async (path) => `contents of ${path}`,
  writeFile: async (path, content) => ({ path, bytes: content.length }),
  listDir: async (path) => `listing of ${path}`,
  on: () => () => {},
  stats: async () => {
    throw new Error('not used here')
  },
}

type Registered = { tool: { name: string; annotations?: { readOnlyHint?: boolean }; inputSchema?: object; execute(input: object, o: { signal: AbortSignal }): Promise<unknown> }; signal?: AbortSignal }

/** A document whose modelContext records what the page registers. */
const fakeDocument = () => {
  const registered: Registered[] = []
  const doc = {
    modelContext: {
      registerTool: async (tool: Registered['tool'], options?: { signal?: AbortSignal }) => {
        registered.push({ tool, signal: options?.signal })
      },
    },
  } as unknown as Document
  return { doc, registered }
}

describe('publishWebMcp', () => {
  it('registers every machine tool with its schema and read-only hint', async () => {
    const { doc, registered } = fakeDocument()
    publishWebMcp(machineTools(machine), doc)
    await Promise.resolve()
    expect(registered.map((r) => [r.tool.name, r.tool.annotations?.readOnlyHint])).toEqual([
      ['run', false],
      ['read_file', true],
      ['write_file', false],
      ['list_dir', true],
      ['machine_stats', true],
    ])
    expect(registered[0]?.tool.inputSchema).toMatchObject({ type: 'object', required: ['cmd'] })
  })

  it('runs a tool when a visiting agent calls it', async () => {
    const { doc, registered } = fakeDocument()
    publishWebMcp(machineTools(machine), doc)
    await Promise.resolve()
    const run = registered.find((r) => r.tool.name === 'run')!
    expect(await run.tool.execute({ cmd: 'ls' }, { signal: new AbortController().signal })).toBe('exit code 0\n\nran ls')
  })

  it('withdraws the tools when asked', async () => {
    const { doc, registered } = fakeDocument()
    const withdraw = publishWebMcp(machineTools(machine), doc)
    await Promise.resolve()
    withdraw()
    expect(registered.every((r) => r.signal?.aborted)).toBe(true)
  })

  it('does nothing in a browser without WebMCP', () => {
    expect(() => publishWebMcp(machineTools(machine), {} as Document)()).not.toThrow()
  })
})
