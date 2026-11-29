/** The machines routes' handlers: request → pool and repo → HAL answer; a missing machine is a problem. */
import { z, type RouteHandler } from '@hono/zod-openapi'
import { decodeCursor, linksOf, originOf, pageOf, ProblemError } from '../../kit/index.js'
import type { MachinePool } from './pool.js'
import type { MachinesRepo } from './repo.js'
import { PATH, type routes } from './routes.js'
import type { MachineRow } from './schema.js'

type Routes = typeof routes
type SnapshotSource = (
  id: string,
) => Promise<{ id: string; bytes: Uint8Array; distro: string; memoryMiB: number; cpus: number }>

const PositionSchema = z.object({ createdAt: z.string(), id: z.string() })

export const machineCard = (
  origin: string,
  row: MachineRow,
  extra: { memory?: { totalMiB: number; availableMiB: number } } = {},
) => {
  const self = `${PATH}/${row.id}`
  const live = row.status === 'running' || row.status === 'booting'
  return {
    ...row,
    expiresAt: live ? new Date(Date.parse(row.lastActiveAt) + row.ttlMinutes * 60_000).toISOString() : null,
    ...extra,
    _links: linksOf(origin, {
      self,
      list: PATH,
      commands: live ? `${self}/commands` : null,
      files: live ? `${self}/files?path=~` : null,
      dir: live ? `${self}/dir?path=~` : null,
      snapshots: live ? `${self}/snapshots` : null,
    }),
  }
}

/** Guest memory from /proc/meminfo, or nothing when the guest doesn't answer in a second. */
const memoryOf = async (pool: MachinePool, id: string) => {
  try {
    const kernel = await pool.kernelOf(id)
    const read = kernel.exec('cat', ['/proc/meminfo'])
    const r = await Promise.race([read, new Promise<null>((resolve) => setTimeout(() => resolve(null), 1_000))])
    if (!r) return undefined
    const kib = (key: string) => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(r.stdout)?.[1] ?? 0)
    return { totalMiB: Math.round(kib('MemTotal') / 1024), availableMiB: Math.round(kib('MemAvailable') / 1024) }
  } catch {
    return undefined
  }
}

export const machinesHandlers = (repo: MachinesRepo, pool: MachinePool, snapshotOf: SnapshotSource) => {
  const rowOf = async (id: string) => {
    const row = await repo.get(id)
    if (!row) throw new ProblemError('not_found', { detail: `No machine ${id}. GET ${PATH} lists them.` })
    return row
  }

  const list: RouteHandler<Routes['list']> = async (c) => {
    const query = c.req.valid('query')
    const rows = await repo.list({
      after: decodeCursor(query.cursor, PositionSchema),
      limit: query.limit,
      status: query.status,
    })
    const last = rows[query.limit - 1]
    const origin = originOf(c)
    const next = rows.length > query.limit && last ? { createdAt: last.createdAt, id: last.id } : null
    return c.json(
      pageOf({
        origin,
        path: PATH,
        query,
        name: 'machines',
        items: rows.slice(0, query.limit).map((row) => machineCard(origin, row)),
        next,
      }),
      200,
    )
  }

  const get: RouteHandler<Routes['get']> = async (c) => {
    const row = await rowOf(c.req.valid('param').id)
    const memory = pool.isLive(row.id) ? await memoryOf(pool, row.id) : undefined
    return c.json(machineCard(originOf(c), await rowOf(row.id), memory ? { memory } : {}), 200)
  }

  const create: RouteHandler<Routes['create']> = async (c) => {
    const input = c.req.valid('json') ?? {}
    const snapshot = input.fromSnapshot ? await snapshotOf(input.fromSnapshot) : undefined
    const row = await pool.create({ ...input, snapshot })
    return c.json(machineCard(originOf(c), row), 201, { location: `${PATH}/${row.id}` })
  }

  const remove: RouteHandler<Routes['remove']> = async (c) => {
    const { id } = c.req.valid('param')
    await rowOf(id)
    await pool.stop(id, 'requested', 'deleted')
    return c.json(machineCard(originOf(c), await rowOf(id)), 200)
  }

  return { list, get, create, remove }
}
