/** Snapshots: save a machine, start copies of it, list and delete them. Handlers and tools live here: they are small. */
import { z, type RouteHandler } from '@hono/zod-openapi'
import { decodeCursor, linksOf, migrate, originOf, pageOf, ProblemError } from '../../kit/index.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import type { Feature } from '../index.js'
import { machineId } from '../machines/tools.js'
import { PATH, routes, TAG } from './routes.js'
import { SNAPSHOTS_MIGRATIONS, type SnapshotRow } from './schema.js'

const PositionSchema = z.object({ createdAt: z.string(), id: z.string() })
const cardOf = (origin: string, row: SnapshotRow) => ({
  ...row,
  _links: linksOf(origin, {
    self: `${PATH}/${row.id}`,
    list: PATH,
    machines: '/api/v1/machines',
    from: `/api/v1/machines/${row.machineId}`,
  }),
})
const mib = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MiB`
const line = (s: SnapshotRow) =>
  `${s.id} · ${s.name} · ${s.distro} · ${s.memoryMiB} MiB · ${mib(s.bytes)} · saved ${s.createdAt.slice(0, 16)}`

const tools: McpTool[] = [
  mcpTool({
    name: 'save_snapshot',
    title: 'Save a machine',
    description:
      'Saves a running machine as a snapshot (its files, installed tools, everything in memory). Later, create_machine with fromSnapshot starts a ready copy in a fraction of a second, instead of installing again.',
    input: z.object({ machine: machineId, name: z.string().describe('What it is, e.g. "python-and-git".') }),
    annotations: { openWorldHint: false },
    cli: {
      name: 'snapshot save',
      examples: [{ run: 'snapshot save <machine> --name base', about: 'Save it as a starting point' }],
    },
    call: ({ machine, name }) => ({
      method: 'POST',
      path: `/api/v1/machines/${encodeURIComponent(machine)}/snapshots`,
      body: { name },
    }),
    summarize: (s: SnapshotRow) => `Saved: ${line(s)}\nStart a copy: create_machine with fromSnapshot "${s.id}".`,
  }),
  mcpTool({
    name: 'list_snapshots',
    title: 'Snapshots',
    description: 'Saved machines you can start copies of, the newest first.',
    input: z.object({
      limit: z.number().int().min(1).max(100).optional().describe('At most this many (default 50).'),
      cursor: z.string().optional().describe('Where the next page starts.'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'snapshot list', examples: [{ run: 'snapshot list', about: 'What you can start from' }] },
    call: (query) => ({ path: PATH, query }),
    summarize: (page: { _embedded: { snapshots: SnapshotRow[] } }) =>
      page._embedded.snapshots.map(line).join('\n') || 'No snapshots yet. save_snapshot makes one.',
  }),
  mcpTool({
    name: 'delete_snapshot',
    title: 'Delete a snapshot',
    description: 'Deletes a snapshot for good.',
    input: z.object({ id: z.string().describe('The snapshot’s id (snp_…).') }),
    annotations: { destructiveHint: true, openWorldHint: false },
    cli: { name: 'snapshot delete', examples: [{ run: 'snapshot delete <id> --yes', about: 'Delete it' }] },
    call: ({ id }) => ({ method: 'DELETE', path: `${PATH}/${encodeURIComponent(id)}` }),
    summarize: () => 'Deleted.',
  }),
]

export const feature: Feature = {
  name: 'snapshots',
  tag: { name: TAG, description: 'Saved machines: save one, start copies of it, delete it.' },
  migrations: SNAPSHOTS_MIGRATIONS,
  register: async (app, { db, parts }) => {
    await migrate(db, 'snapshots', SNAPSHOTS_MIGRATIONS)
    const { snapshots, machines } = parts
    const save: RouteHandler<typeof routes.save> = async (c) => {
      const row = await snapshots.save(machines, c.req.valid('param').id, c.req.valid('json').name)
      return c.json(cardOf(originOf(c), row), 201, { location: `${PATH}/${row.id}` })
    }
    const list: RouteHandler<typeof routes.list> = async (c) => {
      const query = c.req.valid('query')
      const rows = await snapshots.list({
        after: decodeCursor(query.cursor, PositionSchema),
        limit: query.limit,
        owner: parts.access.scope(c),
      })
      const last = rows[query.limit - 1]
      const origin = originOf(c)
      const next = rows.length > query.limit && last ? { createdAt: last.createdAt, id: last.id } : null
      return c.json(
        pageOf({
          origin,
          path: PATH,
          query,
          name: 'snapshots',
          items: rows.slice(0, query.limit).map((row) => cardOf(origin, row)),
          next,
        }),
        200,
      )
    }
    const remove: RouteHandler<typeof routes.remove> = async (c) => {
      const { id } = c.req.valid('param')
      if (!(await snapshots.get(id)))
        throw new ProblemError('not_found', { detail: `No snapshot ${id}. GET ${PATH} lists them.` })
      await snapshots.remove(parts.machines, id)
      return c.body(null, 204)
    }
    app.openapi(routes.save, save)
    app.openapi(routes.list, list)
    app.openapi(routes.remove, remove)
  },
  tools,
  samples: async (request) => {
    const created = await request('/api/v1/machines', {
      method: 'POST',
      body: JSON.stringify({ name: 'snapshot sample', memoryMiB: 256 }),
    })
    const { id: machine, detail } = (await created.json()) as { id?: string; detail?: string }
    if (!created.ok || !machine) throw new Error(`Sample machine (${created.status}): ${detail ?? 'missing ID'}`)

    for (let attempt = 1; ; attempt++) {
      const saved = await request(`/api/v1/machines/${machine}/snapshots`, {
        method: 'POST',
        body: JSON.stringify({ name: 'to delete' }),
      })
      const snapshot = (await saved.json()) as { id?: string; detail?: string }
      if (saved.ok && snapshot.id)
        return { save_snapshot: { machine, name: 'sample' }, list_snapshots: {}, delete_snapshot: { id: snapshot.id } }
      if (attempt >= 3 || saved.status !== 409 || !snapshot.detail?.includes('snapshot: vsock packets in flight'))
        throw new Error(`Sample snapshot (${saved.status}): ${snapshot.detail ?? 'missing ID'}`)
      await new Promise((resolve) => setTimeout(resolve, 100 * attempt))
    }
  },
}
