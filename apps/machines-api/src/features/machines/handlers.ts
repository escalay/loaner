/** The machines routes' handlers: request → pool and repo → HAL answer; a missing machine is a problem. */
import { z, type RouteHandler } from '@hono/zod-openapi'
import { decodeCursor, linksOf, originOf, pageOf, PROBLEMS, ProblemError } from '../../kit/index.js'
import { expiryOf, nameTaken, type MachinePool } from './pool.js'
import type { MachinesRepo } from './repo.js'
import { PATH, type routes } from './routes.js'
import { labelsOf, MAX_LABELS, type Labels, type MachineRow } from './schema.js'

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
  const { expiresAt } = expiryOf(row)
  return {
    ...row,
    labels: labelsOf(row),
    expiresAt: live ? new Date(expiresAt).toISOString() : null,
    expiresInSeconds: live ? Math.max(0, Math.round((expiresAt - Date.now()) / 1000)) : null,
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

/** `team=web,env=dev` as labels; the route has already checked its shape. */
const selectorOf = (selector: string | undefined): Labels =>
  Object.fromEntries(
    (selector ? selector.split(',') : []).map((pair) => [
      pair.slice(0, pair.indexOf('=')),
      pair.slice(pair.indexOf('=') + 1),
    ]),
  )

/** Labels after a change: a value sets one, null removes one, and the rest stay. */
export const mergeLabels = (labels: Labels, change: Record<string, string | null>): Labels => {
  const merged = { ...labels }
  for (const [key, value] of Object.entries(change))
    if (value === null) delete merged[key]
    else merged[key] = value
  if (Object.keys(merged).length > MAX_LABELS)
    throw new ProblemError('bad_request', {
      detail: `A machine has at most ${MAX_LABELS} labels; this change leaves ${Object.keys(merged).length}. Remove some with null.`,
    })
  return merged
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
      name: query.name,
      labels: selectorOf(query.labels),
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
    const { ifExists, ...input } = c.req.valid('json') ?? {}
    if (input.name && ifExists === 'return') {
      const existing = await repo.liveNamed(input.name)
      if (existing) {
        await pool.touch(existing.id)
        return c.json(machineCard(originOf(c), (await repo.get(existing.id))!), 200, {
          'content-location': `${PATH}/${existing.id}`,
        })
      }
    }
    const snapshot = input.fromSnapshot ? await snapshotOf(input.fromSnapshot) : undefined
    const row = await pool.create({ ...input, snapshot })
    return c.json(machineCard(originOf(c), row), 201, { location: `${PATH}/${row.id}` })
  }

  const update: RouteHandler<Routes['update']> = async (c) => {
    const { id } = c.req.valid('param')
    const change = c.req.valid('json')
    await pool.kernelOf(id) // a 404 or 410 for one that isn't running; a change is a use
    const row = await rowOf(id)
    if (change.name) {
      const holder = await repo.liveNamed(change.name)
      if (holder && holder.id !== id) throw nameTaken(change.name, holder.id)
    }
    const labels = change.labels ? mergeLabels(labelsOf(row), change.labels) : undefined
    await repo.update(id, {
      ...(change.name !== undefined ? { name: change.name } : {}),
      ...(labels ? { labels: JSON.stringify(labels) } : {}),
      ...(change.ttlMinutes ? { ttlMinutes: change.ttlMinutes } : {}),
      lastActiveAt: new Date().toISOString(),
    })
    return c.json(machineCard(originOf(c), await rowOf(id)), 200)
  }

  const fork: RouteHandler<Routes['fork']> = async (c) => {
    const { id } = c.req.valid('param')
    const { source, forks } = await pool.fork(id, c.req.valid('json'))
    const origin = originOf(c)
    const created = forks.filter((slot) => 'machine' in slot).length
    const first = forks.find((slot) => 'problem' in slot)
    if (!created && first && 'problem' in first) throw first.problem
    return c.json(
      {
        source: machineCard(origin, source),
        forks: forks.map((slot) =>
          'machine' in slot
            ? { index: slot.index, machine: machineCard(origin, slot.machine) }
            : {
                index: slot.index,
                problem: {
                  code: slot.problem.code,
                  status: PROBLEMS[slot.problem.code].status,
                  detail: slot.problem.options.detail,
                },
              },
        ),
        created,
        failed: forks.length - created,
        _links: linksOf(origin, { source: `${PATH}/${id}`, list: `${PATH}?status=running` }),
      },
      201,
    )
  }

  const remove: RouteHandler<Routes['remove']> = async (c) => {
    const { id } = c.req.valid('param')
    await rowOf(id)
    await pool.stop(id, 'requested', 'deleted')
    return c.json(machineCard(originOf(c), await rowOf(id)), 200)
  }

  return { list, get, create, update, fork, remove }
}
