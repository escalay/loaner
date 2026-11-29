/** The machines routes as MCP tools: thin calls to the routes. */
import { z } from '@hono/zod-openapi'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { PATH } from './routes.js'

type Card = {
  id: string
  name: string | null
  status: string
  distro: string
  memoryMiB: number
  cpus: number
  expiresAt: string | null
  stopReason: string | null
  endReason: string | null
  memory?: { totalMiB: number; availableMiB: number }
}
type Page = { _embedded: { machines: Card[] }; _links: { next?: { href: string } } }

const line = (m: Card) =>
  [
    `${m.id}${m.name ? ` (${m.name})` : ''}`,
    m.status,
    `${m.distro} · ${m.memoryMiB} MiB · ${m.cpus} CPU`,
    m.expiresAt ? `idle stop ${m.expiresAt}` : m.stopReason ? `${m.stopReason}: ${m.endReason}` : m.endReason,
  ]
    .filter(Boolean)
    .join(' · ')
export const machineId = z.string().describe('The machine’s id (mch_…), from create_machine or list_machines.')

export const machinesTools: McpTool[] = [
  mcpTool({
    name: 'create_machine',
    title: 'Make a Linux machine',
    description:
      'Boots a fresh Linux machine (Debian 13, aarch64) in about half a second, ready for run_command. It has internet access and passwordless sudo as "user". Start here. fromSnapshot makes a copy of a saved machine instead.',
    input: z.object({
      name: z.string().optional().describe('A label for people.'),
      distro: z.enum(['debian', 'alpine']).optional().describe('debian (default, apt) or alpine (apk).'),
      memoryMiB: z.number().int().optional().describe('Guest memory in MiB (default 1024).'),
      cpus: z.number().int().optional().describe('CPUs, 1 to 4 (default 1).'),
      ttlMinutes: z.number().int().optional().describe('Stop it after this many idle minutes (default 120).'),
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
    description: 'Your machines, the newest first. status=running keeps the ones you can use.',
    input: z.object({
      status: z.enum(['booting', 'running', 'stopped', 'lost']).optional().describe('Only machines in this state.'),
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
