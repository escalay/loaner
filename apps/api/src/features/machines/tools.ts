/** The machines routes as MCP tools: thin calls to the routes. */
import { z } from '@hono/zod-openapi'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { RUNTIMES } from '../../drivers/index.js'
import { PATH } from './routes.js'

type Card = {
  id: string
  name: string | null
  status: string
  runtime: string
  disk?: { usedBytes: number | null; limitBytes: number } | null
  distro: string
  memoryMiB: number
  cpus: number
  expiresAt: string | null
  expiresInSeconds: number | null
  labels: Record<string, string>
  stopReason: string | null
  endReason: string | null
  memory?: { totalMiB: number; availableMiB: number }
}
type Page = { _embedded: { machines: Card[] }; _links: { next?: { href: string } } }

const idleIn = (seconds: number) =>
  seconds >= 120 ? `${Math.round(seconds / 60)} min` : `${seconds} s (extend_machine keeps it)`
const labels = z
  .record(z.string(), z.string())
  .optional()
  .describe('Labels to find it by later (list_machines labels), e.g. {"task": "fix-login"}.')

const line = (m: Card) =>
  [
    `${m.id}${m.name ? ` (${m.name})` : ''}`,
    m.status,
    `${m.runtime} ${m.distro} · ${m.memoryMiB} MiB · ${m.cpus} CPU`,
    m.disk?.usedBytes != null
      ? `disk ${Math.round(m.disk.usedBytes / 2 ** 20)} of ${Math.round(m.disk.limitBytes / 2 ** 20)} MiB`
      : '',
    Object.keys(m.labels).length
      ? Object.entries(m.labels)
          .map(([key, value]) => `${key}=${value}`)
          .join(',')
      : '',
    m.expiresInSeconds !== null
      ? `stops idle in ${idleIn(m.expiresInSeconds)}`
      : m.stopReason
        ? `${m.stopReason}: ${m.endReason}`
        : m.endReason,
  ]
    .filter(Boolean)
    .join(' · ')
interface ForkCommand {
  id?: string
  status?: string
  state?: string
  exitCode?: number | null
  detail?: string
  output?: { tail: string }
}

/** One copy's command, in a line or a few: how it ended and the end of its output. */
const commandLine = (command: ForkCommand) => {
  if (!command.status) return `   command did not start: ${command.detail ?? 'unknown reason'}`
  const end =
    command.status === 'running'
      ? `still running: get_command ${command.id} with wait 25`
      : command.state === 'exited'
        ? `exit ${command.exitCode}`
        : command.state
  const tail = (command.output?.tail ?? '').trimEnd().split('\n').slice(-6).join('\n      ')
  return `   ${command.id}: ${end}${tail ? `\n      ${tail}` : ''}`
}

export const machineId = z
  .string()
  .describe('The machine’s id (mch_…), from create_machine or list_machines, or the name of a running one.')

interface Capabilities {
  runtime: string
  fork: string
  snapshots: string
  liveNetwork: boolean
  console: boolean
  egress: string
  arch: string
  kernel: string
  fuse: boolean
}

export const machinesTools: McpTool[] = [
  mcpTool({
    name: 'list_runtimes',
    title: 'Runtimes',
    description:
      'What can run machines on this server (the default first) and what each can do: create_machine takes one as runtime.',
    input: z.object({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'machine runtimes', examples: [{ run: 'machine runtimes', about: 'What can run a machine here' }] },
    call: () => ({ path: '/api/v1/runtimes' }),
    summarize: (r: { default: string; runtimes: Capabilities[] }) =>
      r.runtimes
        .map(
          (c) =>
            `${c.runtime}${c.runtime === r.default ? ' (default)' : ''}: ${c.arch}, ${c.kernel === 'own' ? 'own kernel' : 'shared kernel'}${c.fuse ? ', FUSE mounts' : ', no FUSE'}, fork ${c.fork}, snapshots ${c.snapshots}, network ${c.egress === 'proxy' ? 'through an HTTP proxy only' : 'any TCP/UDP'}${c.liveNetwork ? ', rules change live' : ''}${c.console ? ', console log' : ''}`,
        )
        .join('\n'),
  }),
  mcpTool({
    name: 'create_machine',
    title: 'Make a Linux machine',
    description:
      'Boots a fresh Linux machine (Debian 13 by default) in about a second, ready for run_command. It has internet access and passwordless sudo as "user". Start here. fromSnapshot makes a copy of a saved machine instead.',
    input: z.object({
      name: z
        .string()
        .optional()
        .describe(
          'A name to find it by. One running machine has it at a time; a taken one is an error unless ifExists is "return".',
        ),
      ifExists: z
        .enum(['fail', 'return'])
        .optional()
        .describe('"return": if a running machine already has this name, get it back instead (find-or-make).'),
      labels,
      network: z
        .object({
          mode: z.enum(['open', 'allowlist', 'off']),
          allow: z.array(z.string()).optional(),
          deny: z.array(z.string()).optional(),
        })
        .optional()
        .describe(
          'What it may reach: {"mode":"open"} (default: the internet, not the LAN), {"mode":"allowlist","allow":["*.github.com"]}, or {"mode":"off"}.',
        ),
      distro: z.enum(['debian', 'alpine']).optional().describe('debian (default, apt) or alpine (apk).'),
      template: z
        .string()
        .optional()
        .describe('Start from this template (list_templates): an image or Dockerfile with its tools installed once.'),
      runtime: z
        .enum(RUNTIMES)
        .optional()
        .describe(
          'What runs it, among the ones this server has (list_runtimes says which, and each one’s CPU architecture): wasm (aarch64, its own kernel, FUSE mounts, memory forks, slower compute) or container (Docker: native speed, file-only forks, network through an HTTP proxy, no FUSE). Default: the server’s first.',
        ),
      memoryMiB: z.number().int().optional().describe('Guest memory in MiB (default 1024).'),
      diskMiB: z
        .number()
        .int()
        .optional()
        .describe(
          'The most it may write to its disk, in MiB (default 10240), where capabilities.diskQuota: past it, it stops.',
        ),
      cpus: z.number().int().optional().describe('CPUs, 1 to 4 (default 1).'),
      ttlMinutes: z
        .number()
        .int()
        .optional()
        .describe(
          'Stop it after this many idle minutes (default 120). Any call on it, or a command still running, counts as use.',
        ),
      fromSnapshot: z.string().optional().describe('A snapshot id (list_snapshots) to start from.'),
    }),
    annotations: { openWorldHint: true },
    cli: {
      name: 'machine create',
      examples: [{ run: 'machine create --name build-box', about: 'A fresh Debian machine' }],
    },
    call: (body) => ({ method: 'POST', path: PATH, body }),
    summarize: (m: Card) => `Made: ${line(m)}\nNext: run_command with machine ${m.id}.`,
  }),
  mcpTool({
    name: 'list_machines',
    title: 'Machines',
    description:
      'Your machines, the newest first. status=running keeps the ones you can use; labels or name finds the ones you made earlier.',
    input: z.object({
      status: z.enum(['booting', 'running', 'stopped', 'lost']).optional().describe('Only machines in this state.'),
      name: z.string().optional().describe('Only machines with this name.'),
      forkedFrom: z
        .string()
        .optional()
        .describe(
          'Only the copies fork_machine made of this machine (mch_…); with status=running, the ones to clean up.',
        ),
      labels: z
        .string()
        .optional()
        .describe('Only machines with every one of these labels: "task=fix-login,agent=a1".'),
      limit: z.number().int().min(1).max(100).optional().describe('At most this many (default 50).'),
      cursor: z.string().optional().describe('Where the next page starts: the cursor the last page ended with.'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'machine list', examples: [{ run: 'machine list --status running', about: 'The ones you can use' }] },
    call: (query) => ({ path: PATH, query }),
    summarize: (page: Page) => {
      const cursor = page._links.next && new URL(page._links.next.href).searchParams.get('cursor')
      return [
        page._embedded.machines.map(line).join('\n') || 'No machines. create_machine makes one.',
        ...(cursor ? [`More: list_machines with cursor ${cursor}`] : []),
      ].join('\n')
    },
  }),
  mcpTool({
    name: 'get_machine',
    title: 'One machine',
    description: 'A machine’s status, why it ended if it did, and its free memory while it runs.',
    input: z.object({ machine: machineId }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'machine view', examples: [{ run: 'machine view <machine>', about: 'Its status and memory' }] },
    call: ({ machine }) => ({ path: `${PATH}/${encodeURIComponent(machine)}` }),
    summarize: (m: Card) =>
      [line(m), m.memory ? `memory: ${m.memory.availableMiB} of ${m.memory.totalMiB} MiB free` : '']
        .filter(Boolean)
        .join('\n'),
  }),
  mcpTool({
    name: 'update_machine',
    title: 'Change a machine',
    description:
      'Renames a machine, sets labels (null removes one), or changes how long it may sit unused (ttlMinutes, from now).',
    input: z.object({
      machine: machineId,
      name: z.string().nullable().optional().describe('A new name, or null to drop it.'),
      labels: z
        .record(z.string(), z.string().nullable())
        .optional()
        .describe('Labels to set; null removes one; the rest stay.'),
      ttlMinutes: z.number().int().min(1).max(1440).optional().describe('Idle minutes allowed from now on.'),
    }),
    annotations: { openWorldHint: false },
    cli: {
      name: 'machine update',
      examples: [{ run: 'machine update <machine> --name api-tests', about: 'Rename it' }],
    },
    call: ({ machine, ...body }) => ({ method: 'PATCH', path: `${PATH}/${encodeURIComponent(machine)}`, body }),
    summarize: (m: Card) => `Changed: ${line(m)}`,
  }),
  mcpTool({
    name: 'extend_machine',
    title: 'Keep a machine longer',
    description:
      'Keeps a machine from stopping idle: it may now sit unused for ttlMinutes from now. Use it when you will come back to a machine later, or after a machine.expiring event.',
    input: z.object({
      machine: machineId,
      ttlMinutes: z.number().int().min(1).max(1440).describe('Idle minutes allowed from now (up to 1440).'),
    }),
    annotations: { openWorldHint: false },
    route: 'PATCH /api/v1/machines/{id}',
    cli: {
      name: 'machine extend',
      examples: [{ run: 'machine extend <machine> --ttl-minutes 240', about: 'Four more hours idle' }],
    },
    call: ({ machine, ttlMinutes }) => ({
      method: 'PATCH',
      path: `${PATH}/${encodeURIComponent(machine)}`,
      body: { ttlMinutes },
    }),
    summarize: (m: Card) => `Kept: ${line(m)}`,
  }),
  mcpTool({
    name: 'fork_machine',
    title: 'Copy a machine',
    description:
      'Makes count running copies of a machine as it is now (files, installed tools, running processes), each on its own from then on, in about a second. Use it to try several fixes or approaches at once, then keep the one that works and delete the rest. Commands you started stay with the source. Each copy works or fails on its own.',
    input: z.object({
      machine: machineId,
      count: z
        .number()
        .int()
        .min(1)
        .max(10)
        .optional()
        .describe('How many copies (up to 10, and the free machine slots). Leave it out when commands says.'),
      commands: z
        .array(z.string())
        .min(1)
        .max(10)
        .optional()
        .describe(
          'One shell command per copy, started as soon as it runs (copy 1 runs the first…): try a different fix on each in one call. The answer has each command’s exit code and output.',
        ),
      cwd: z.string().optional().describe('Where each command runs (default the home folder; "~/app" works).'),
      wait: z.number().int().min(0).max(25).optional().describe('Seconds to wait for the commands (default 20).'),
      name: z.string().optional().describe('Copies are called <name>-1 … <name>-<count>.'),
      labels,
      ttlMinutes: z.number().int().min(1).max(1440).optional().describe('Idle minutes for the copies.'),
    }),
    annotations: { idempotentHint: false, openWorldHint: false },
    cli: {
      name: 'machine fork',
      examples: [{ run: 'machine fork <machine> --count 3 --name try', about: 'Three copies: try-1, try-2, try-3' }],
    },
    call: ({ machine, ...body }) => ({ method: 'POST', path: `${PATH}/${encodeURIComponent(machine)}/fork`, body }),
    summarize: (r: {
      created: number
      failed: number
      passed?: string[]
      forks: {
        index: number
        machine?: Card
        problem?: { code: string; detail?: string }
        command?: ForkCommand
      }[]
    }) =>
      [
        `${r.created} cop${r.created === 1 ? 'y' : 'ies'} made${r.failed ? `, ${r.failed} failed` : ''}:`,
        ...r.forks.flatMap((slot) =>
          slot.machine
            ? [`${slot.index + 1}. ${line(slot.machine)}`, ...(slot.command ? [commandLine(slot.command)] : [])]
            : [`${slot.index + 1}. failed: ${slot.problem?.detail ?? slot.problem?.code}`],
        ),
        ...(r.passed ? [`Exited 0: ${r.passed.length ? r.passed.join(', ') : 'none of them'}`] : []),
        r.forks.some((slot) => slot.command)
          ? 'Keep the copy whose command did what you wanted; delete_machine the rest (list_machines forkedFrom finds them).'
          : 'Next: run_command on each copy; delete_machine the ones you don’t keep.',
      ].join('\n'),
  }),
  mcpTool({
    name: 'delete_machine',
    title: 'Delete a machine',
    description: 'Powers a machine off for good, with its files. Commands still running end as lost.',
    input: z.object({ machine: machineId }),
    annotations: { destructiveHint: true, openWorldHint: false },
    cli: {
      name: 'machine delete',
      examples: [{ run: 'machine delete <machine> --yes', about: 'Power it off for good' }],
    },
    call: ({ machine }) => ({ method: 'DELETE', path: `${PATH}/${encodeURIComponent(machine)}` }),
    summarize: (m: Card) => `Deleted: ${line(m)}`,
  }),
]
