import { statsLine, type Machine } from '@unkernel-agent/machine'
import { z } from 'zod'

/** A tool defined once; adapters hand it to the chat, WebMCP or an MCP server. */
export interface MachineTool<Input extends z.ZodType = z.ZodType> {
  name: string
  label: string
  description: string
  /** Changes nothing on the machine, so callers may run it without asking. */
  readOnly?: boolean
  input: Input
  execute(args: z.infer<Input>): Promise<string>
}

const tool = <Input extends z.ZodType>(t: MachineTool<Input>) => t as unknown as MachineTool

/** The machine's verbs as tools a model can call. */
export const machineTools = (machine: Machine): MachineTool[] => [
  tool({
    name: 'run',
    label: 'Run a command',
    description:
      'Run a shell command (bash) on the Linux machine and get its output and exit code. ' +
      'The person watches it type into the "agent" terminal tab. Never start interactive programs.',
    input: z.object({
      cmd: z.string().describe('The command line, as typed at a bash prompt.'),
      timeoutSeconds: z.number().int().min(1).max(600).default(60).describe('Interrupted with Ctrl-C after this long.'),
    }),
    execute: async ({ cmd, timeoutSeconds }) => {
      const r = await machine.run(cmd, { timeoutMs: timeoutSeconds * 1000 })
      const status = r.timedOut ? `timed out after ${timeoutSeconds}s and was interrupted` : `exit code ${r.exitCode}`
      return `${status}\n\n${r.output || '(no output)'}`
    },
  }),
  tool({
    name: 'read_file',
    label: 'Read a file',
    readOnly: true,
    description: 'Read a text file from the machine (up to 64 KB). ~ is the home directory.',
    input: z.object({ path: z.string() }),
    execute: ({ path }) => machine.readFile(path),
  }),
  tool({
    name: 'write_file',
    label: 'Write a file',
    description: 'Create or replace a file on the machine, making folders as needed. Use it for anything longer than a line.',
    input: z.object({ path: z.string(), content: z.string() }),
    execute: async ({ path, content }) => {
      const r = await machine.writeFile(path, content)
      return `wrote ${r.bytes} bytes to ${r.path}`
    },
  }),
  tool({
    name: 'list_dir',
    label: 'List a folder',
    readOnly: true,
    description: 'List a folder on the machine with sizes and permissions.',
    input: z.object({ path: z.string().default('~') }),
    execute: ({ path }) => machine.listDir(path),
  }),
  tool({
    name: 'machine_stats',
    label: 'Check the machine',
    readOnly: true,
    description:
      'What the machine is doing right now: CPU, memory, disk, network and the busiest processes. Use it to tell a stuck command from a busy one, or to find what uses memory.',
    input: z.object({ processes: z.number().int().min(1).max(50).default(8).describe('How many of the busiest processes to list.') }),
    execute: async ({ processes }) => {
      const s = await machine.stats()
      const mib = (b: number) => `${Math.round(b / 1048576)} MiB`
      const pct = (n: number | null) => (n === null ? '?' : `${Math.round(n * 100)}%`)
      return [
        statsLine(s),
        `load ${s.cpu.load ? `${s.cpu.load.one} ${s.cpu.load.five} ${s.cpu.load.fifteen}` : '?'} · ${s.cpu.tasks ?? '?'} tasks · up ${s.uptimeSeconds ?? '?'} s`,
        ...s.disks.map((d) => `disk ${d.mount}: ${mib(d.usedBytes)} of ${mib(d.sizeBytes)}`),
        `network: ${s.network.rxBytesPerSecond === null ? '?' : `${Math.round(s.network.rxBytesPerSecond / 1024)} KiB/s`} in, ${s.network.txBytesPerSecond === null ? '?' : `${Math.round(s.network.txBytesPerSecond / 1024)} KiB/s`} out`,
        'processes (pid · CPU of one core · memory · command):',
        ...s.processes.slice(0, processes).map((p) => `${p.pid} · ${pct(p.cpu)} · ${mib(p.memoryBytes)} · ${p.command}`),
      ].join('\n')
    },
  }),
]
