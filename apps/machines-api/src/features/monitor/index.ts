/** Monitor: a machine's live numbers (unkernel's own /proc reader) and its console log (by offset, live, or whole). */
import { z, type RouteHandler } from '@hono/zod-openapi'
import { streamSSE } from 'hono/streaming'
import { statsLine, type MachineStats } from '@unkernel-agent/machine'
import { linksOf, originOf, pathWith, ProblemError } from '../../kit/index.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { applyWait, followLog, readSlice, resumeOffset, serveText, waitSeconds } from '../../kit/streams/index.js'
import type { Feature } from '../index.js'
import { PATH as MACHINES } from '../machines/routes.js'
import { machineId } from '../machines/tools.js'
import { routes, TAG } from './routes.js'

const DEFAULT_PROCESSES = 20
/** Terminal escapes (colours, titles) make console text hard to read for a model. */
// oxlint-disable-next-line no-control-regex -- matching escape characters is the point
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\r/g, '')
const mib = (b: number) => `${Math.round(b / 1048576)} MiB`
const pct = (n: number | null) => (n === null ? '?' : `${Math.round(n * 100)}%`)

type Stats = MachineStats & { _links: unknown }

const tools: McpTool[] = [
  mcpTool({
    name: 'machine_stats',
    title: 'Check a machine',
    description:
      'What a machine is doing right now: CPU, memory, disk, network and the busiest processes. Use it to tell a stuck command from a busy one (a long install shows dpkg or a compiler near 100%), or to find what fills memory.',
    input: z.object({
      machine: machineId,
      processes: z.number().int().min(0).max(200).optional().describe('How many processes to list (default 20).'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: {
      name: 'machine stats',
      examples: [{ run: 'machine stats <machine>', about: 'CPU, memory and the busiest processes' }],
    },
    call: ({ machine, processes }) => ({
      path: `${MACHINES}/${encodeURIComponent(machine)}/stats`,
      query: { processes },
    }),
    summarize: (s: Stats) =>
      [
        statsLine(s),
        `load ${s.cpu.load ? `${s.cpu.load.one} ${s.cpu.load.five} ${s.cpu.load.fifteen}` : '?'} · ${s.cpu.tasks ?? '?'} tasks · ${s.cpu.count} CPU · up ${s.uptimeSeconds ?? '?'} s`,
        ...s.disks.map((d) => `disk ${d.mount}: ${mib(d.usedBytes)} of ${mib(d.sizeBytes)} used`),
        `network: ${s.network.rxBytesPerSecond === null ? '?' : `${Math.round(s.network.rxBytesPerSecond / 1024)} KiB/s`} in · ${s.network.txBytesPerSecond === null ? '?' : `${Math.round(s.network.txBytesPerSecond / 1024)} KiB/s`} out`,
        s.processes.length ? 'pid · CPU (of one core) · memory · command' : '',
        ...s.processes.map((p) => `${p.pid} · ${pct(p.cpu)} · ${mib(p.memoryBytes)} · ${p.command}`),
      ]
        .filter(Boolean)
        .join('\n'),
  }),
  mcpTool({
    name: 'read_console',
    title: 'Read a machine’s console',
    description:
      'A machine’s console log: its boot, kernel messages (out of memory kills, crashes) and console shell. Read it when a machine or command ended as lost, or behaves oddly. Start at offset 0, then pass back nextOffset.',
    input: z.object({
      machine: machineId,
      offset: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('The byte to start at: 0, or the nextOffset the last read gave.'),
      wait: z.number().int().min(0).max(25).optional().describe('Seconds to wait for new bytes.'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: {
      name: 'machine console',
      examples: [{ run: 'machine console <machine>', about: 'Its boot and kernel messages' }],
    },
    call: ({ machine, ...query }) => ({ path: `${MACHINES}/${encodeURIComponent(machine)}/console`, query }),
    summarize: (s: { text: string; nextOffset: number; eof: boolean; note?: string; size: number }) =>
      [
        plain(s.text) || s.note || '(nothing)',
        s.eof
          ? `--- end of the console (${s.size} bytes) ---`
          : `--- next: read_console with offset ${s.nextOffset} ---`,
      ].join('\n'),
  }),
]

export const feature: Feature = {
  name: 'monitor',
  tag: { name: TAG, description: 'A machine’s live numbers and its console log.' },
  migrations: [],
  register: async (app, { parts }) => {
    const { machines } = parts

    const stats: RouteHandler<typeof routes.stats> = async (c) => {
      const { id } = c.req.valid('param')
      const { processes = DEFAULT_PROCESSES, interval = 2 } = c.req.valid('query')
      const card = (s: MachineStats) => ({
        ...s,
        processes: s.processes.slice(0, processes),
        _links: linksOf(originOf(c), {
          self: pathWith(`${MACHINES}/${id}/stats`, { processes }),
          machine: `${MACHINES}/${id}`,
          console: `${MACHINES}/${id}/console?offset=0`,
        }),
      })
      if ((c.req.header('accept') ?? '').includes('text/event-stream')) {
        await machines.kernelOf(id)
        c.header('cache-control', 'no-store')
        c.header('x-accel-buffering', 'no')
        return streamSSE(c, async (stream) => {
          let open = true
          stream.onAbort(() => {
            open = false
          })
          while (open && machines.isLive(id)) {
            const s = await machines.statsOf(id).catch(() => null)
            if (s) await stream.writeSSE({ event: 'stats', id: s.at, data: JSON.stringify(card(s)) })
            await stream.sleep(interval * 1000)
          }
          if (open) await stream.writeSSE({ event: 'end', data: JSON.stringify({ machine: id, live: false }) })
        }) as never
      }
      return c.json(card(await machines.statsOf(id)), 200)
    }

    const consoleLog: RouteHandler<typeof routes.console> = async (c) => {
      const { id } = c.req.valid('param')
      const query = c.req.valid('query')
      const log = machines.consoleOf(id)
      if (!log) {
        if (!(await machines.row(id)))
          throw new ProblemError('not_found', { detail: `No machine ${id}. GET ${MACHINES} lists them.` })
        throw new ProblemError('not_found', { detail: `Machine ${id} has no console log kept.` })
      }
      const accept = c.req.header('accept') ?? ''
      if (accept.includes('text/event-stream'))
        return followLog(c, log, { offset: resumeOffset(c, query.offset) }) as never
      if (accept.includes('text/plain') && !accept.includes('json')) return (await serveText(c, log)) as never
      const seconds = waitSeconds(c, query.wait)
      applyWait(c, seconds)
      const slice = await readSlice(log, {
        offset: query.offset,
        limit: query.limit,
        waitSeconds: seconds,
        signal: c.req.raw.signal,
      })
      const self = `${MACHINES}/${id}/console`
      return c.json(
        {
          ...slice,
          _links: linksOf(originOf(c), {
            self: pathWith(self, { offset: slice.offset }),
            next: slice.eof ? null : pathWith(self, { offset: slice.nextOffset, wait: 25 }),
            machine: `${MACHINES}/${id}`,
          }),
        },
        200,
      )
    }

    app.openapi(routes.stats, stats)
    app.openapi(routes.console, consoleLog)
  },
  tools,
  samples: async (request) => {
    const { id: machine } = (await (
      await request('/api/v1/machines', {
        method: 'POST',
        body: JSON.stringify({ name: 'monitor sample', memoryMiB: 256 }),
      })
    ).json()) as { id: string }
    return { machine_stats: { machine, processes: 5 }, read_console: { machine, offset: 0 } }
  },
}
