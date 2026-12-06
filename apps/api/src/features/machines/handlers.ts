/** The machines routes' handlers: request → pool and repo → HAL answer; a missing machine is a problem. */
import { z, type RouteHandler } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { decodeCursor, linksOf, originOf, pageOf, PROBLEMS, ProblemError } from '../../kit/index.js'
import type { Access } from '../access/access.js'
import type { TemplateRow } from '../templates/schema.js'
import { expiryOf, nameTaken, type MachinePool } from './pool.js'
import type { MachinesRepo } from './repo.js'
import { PATH, type routes } from './routes.js'
import { labelsOf, MAX_LABELS, type Labels, type MachineRow } from './schema.js'
import type { NetworkPolicy } from '../../drivers/policy.js'
import type { Capabilities, Runtime } from '../../drivers/index.js'

type Routes = typeof routes
type SnapshotSource = (id: string) => Promise<{
  id: string
  bytes: Uint8Array
  distro: string
  memoryMiB: number
  cpus: number
  owner: string | null
  networked: boolean
  runtime: Runtime
}>

const PositionSchema = z.object({ createdAt: z.string(), id: z.string() })

export const machineCard = (
  origin: string,
  row: MachineRow,
  capabilities: Capabilities,
  extra: { memory?: { totalMiB: number; availableMiB: number }; diskUsedBytes?: number | null } = {},
) => {
  const self = `${PATH}/${row.id}`
  const live = row.status === 'running' || row.status === 'booting'
  const { expiresAt } = expiryOf(row)
  // The handle is the driver's own way back to it, not the caller's
  const { handle, ...shown } = row
  void handle
  return {
    ...shown,
    labels: labelsOf(row),
    network: JSON.parse(row.network) as NetworkPolicy,
    capabilities,
    disk:
      capabilities.diskQuota && live
        ? { usedBytes: extra.diskUsedBytes ?? null, limitBytes: row.diskMiB * 1024 * 1024 }
        : null,
    expiresAt: live ? new Date(expiresAt).toISOString() : null,
    expiresInSeconds: live ? Math.max(0, Math.round((expiresAt - Date.now()) / 1000)) : null,
    ...(extra.memory ? { memory: extra.memory } : {}),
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

/** Guest memory from /proc/meminfo, or nothing when the guest doesn't answer in a second. Looking isn't using it. */
const memoryOf = async (pool: MachinePool, id: string) => {
  try {
    const guest = await pool.guestOf(id, { use: false })
    const read = guest.exec('cat', ['/proc/meminfo'])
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

/** Runs a command on a machine as POST …/commands would for this caller, answering its card (or problem). */
export type RunOn = (
  c: Context,
  machineId: string,
  body: { cmd: string; cwd?: string; wait?: number },
) => Promise<Record<string, unknown>>

export const machinesHandlers = (
  repo: MachinesRepo,
  pool: MachinePool,
  snapshotOf: SnapshotSource,
  access: Access,
  runOn: RunOn,
  templateOf: (name: string) => Promise<TemplateRow | undefined>,
) => {
  /** A template this caller may start from, built: else a problem saying where it stands. */
  const templateFor = async (c: Parameters<Access['canSee']>[0], name: string) => {
    const row = await templateOf(name)
    if (!row || !(row.builtin || access.canSee(c, row.owner)))
      throw new ProblemError('not_found', { detail: `No template "${name}". GET /api/v1/templates lists them.` })
    if (row.status !== 'ready')
      throw new ProblemError('conflict', {
        detail:
          row.status === 'building'
            ? `Template "${name}" is still building: GET /api/v1/templates/${name}?wait=25 until its status is ready.`
            : `Template "${name}" failed to build: ${row.error?.split('\n')[0] ?? 'see its error'}. Fix it and make it again.`,
      })
    return {
      name,
      source: {
        ...(row.image ? { image: row.image } : {}),
        ...(row.dockerfile ? { dockerfile: row.dockerfile } : {}),
        ...(row.memoryMiB ? { memoryMiB: row.memoryMiB } : {}),
      },
      distro: row.distro ?? 'debian',
      runtime: (row.runtime ?? 'container') as Runtime,
      version: row.readyAt ?? undefined,
    }
  }
  /** A live machine with this name: one the caller may see is answered as it is; another's name is just taken. */
  const holderOfName = async (c: Parameters<Access['canSee']>[0], name: string) => {
    const holder = await repo.liveNamed(name)
    if (holder && !access.canSee(c, holder.owner))
      throw new ProblemError('conflict', {
        detail: `"${name}" is taken by a machine your key doesn’t see. Pick another name.`,
      })
    return holder
  }

  const card = (origin: string, row: MachineRow, extra?: Parameters<typeof machineCard>[3]) =>
    machineCard(origin, row, pool.capabilitiesOf(row.runtime), { ...extra, diskUsedBytes: pool.diskOf(row.id) })

  const rowOf = async (id: string) => {
    const row = await repo.get(id)
    if (!row) throw new ProblemError('not_found', { detail: `No machine ${id}. GET ${PATH} lists them.` })
    return row
  }

  const runtimes: RouteHandler<Routes['runtimes']> = async (c) => {
    const names = pool.runtimes()
    return c.json(
      {
        default: names[0]!,
        runtimes: names.map((runtime) => pool.capabilitiesOf(runtime)),
        _links: linksOf(originOf(c), { self: '/api/v1/runtimes', machines: PATH }),
      },
      200,
    )
  }

  const list: RouteHandler<Routes['list']> = async (c) => {
    const query = c.req.valid('query')
    const rows = await repo.list({
      after: decodeCursor(query.cursor, PositionSchema),
      limit: query.limit,
      status: query.status,
      name: query.name,
      forkedFrom: query.forkedFrom,
      labels: selectorOf(query.labels),
      owner: access.scope(c),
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
        items: rows.slice(0, query.limit).map((row) => card(origin, row)),
        next,
      }),
      200,
    )
  }

  const get: RouteHandler<Routes['get']> = async (c) => {
    const row = await rowOf(c.req.valid('param').id)
    const memory = pool.isLive(row.id) ? await memoryOf(pool, row.id) : undefined
    return c.json(card(originOf(c), await rowOf(row.id), memory ? { memory } : {}), 200)
  }

  const create: RouteHandler<Routes['create']> = async (c) => {
    const { ifExists, ...asked } = c.req.valid('json') ?? {}
    if (asked.name && ifExists === 'return') {
      const existing = await holderOfName(c, asked.name)
      if (existing) {
        await pool.touch(existing.id)
        return c.json(card(originOf(c), (await repo.get(existing.id))!), 200, {
          'content-location': `${PATH}/${existing.id}`,
        })
      }
    }
    if (asked.name) await holderOfName(c, asked.name)
    const [name] = await access.checkMake(c, {
      names: [asked.name],
      ttlMinutes: asked.ttlMinutes,
      networkMode: asked.network?.mode ?? 'open',
    })
    const { network: rules, ...rest } = asked
    const input = {
      ...rest,
      ...(name ? { name } : {}),
      ...(rules ? { network: { mode: rules.mode, allow: rules.allow ?? [], deny: rules.deny ?? [] } } : {}),
    }
    const template = input.template ? await templateFor(c, input.template) : undefined
    const snapshot = input.fromSnapshot ? await snapshotOf(input.fromSnapshot) : undefined
    if (snapshot && !access.canSee(c, snapshot.owner))
      throw new ProblemError('not_found', {
        detail: `No snapshot ${input.fromSnapshot}. GET /api/v1/snapshots lists yours.`,
      })
    const row = await pool.create({ ...input, snapshot, template, owner: access.ownerFor(c) })
    return c.json(card(originOf(c), row), 201, { location: `${PATH}/${row.id}` })
  }

  const update: RouteHandler<Routes['update']> = async (c) => {
    const { id } = c.req.valid('param')
    const change = c.req.valid('json')
    await pool.guestOf(id) // a 404 or 410 for one that isn't running; a change is a use
    const row = await rowOf(id)
    if (change.name) {
      const holder = await holderOfName(c, change.name)
      if (holder && holder.id !== id) throw nameTaken(change.name, holder.id)
    }
    // A made key's machine stays within its policy: its prefix, its longest idle time, its network modes
    await access.checkMake(c, {
      names: change.name ? [change.name] : [],
      count: 0,
      ttlMinutes: change.ttlMinutes,
      networkMode: change.network?.mode,
    })
    const before = JSON.parse(row.network) as NetworkPolicy
    const network = change.network
      ? { mode: change.network.mode, allow: change.network.allow ?? [], deny: change.network.deny ?? [] }
      : undefined
    if (network && (network.mode === 'off') !== (before.mode === 'off'))
      throw new ProblemError('conflict', {
        detail: `A running machine’s network device is fixed: it is ${before.mode === 'off' ? 'off, so it has none' : 'on'}. Switch between open and allowlist freely; for ${network.mode === 'off' ? 'no network' : 'a network'}, make a new machine with network.mode ${network.mode}.`,
      })
    if (network) await pool.setNetwork(id, network)
    const labels = change.labels ? mergeLabels(labelsOf(row), change.labels) : undefined
    await repo.update(id, {
      ...(change.name !== undefined ? { name: change.name } : {}),
      ...(labels ? { labels: JSON.stringify(labels) } : {}),
      ...(change.ttlMinutes ? { ttlMinutes: change.ttlMinutes } : {}),
      ...(network ? { network: JSON.stringify(network) } : {}),
      lastActiveAt: new Date().toISOString(),
    })
    return c.json(card(originOf(c), await rowOf(id)), 200)
  }

  const fork: RouteHandler<Routes['fork']> = async (c) => {
    const { id } = c.req.valid('param')
    const spec = c.req.valid('json')
    const count = spec.count ?? spec.commands!.length
    const [name] = await access.checkMake(c, { names: [spec.name], count, ttlMinutes: spec.ttlMinutes })
    const { source, forks } = await pool.fork(id, {
      count,
      labels: spec.labels,
      ttlMinutes: spec.ttlMinutes,
      ...(name ? { name } : {}),
      owner: access.ownerFor(c),
    })
    // Each copy starts its own command at once; all of them are waited for together
    const commands = await Promise.all(
      forks.map((slot) =>
        'machine' in slot && spec.commands
          ? runOn(c, slot.machine.id, {
              cmd: spec.commands[slot.index]!,
              ...(spec.cwd ? { cwd: spec.cwd } : {}),
              wait: spec.wait ?? 20,
            })
          : undefined,
      ),
    )
    const origin = originOf(c)
    const created = forks.filter((slot) => 'machine' in slot).length
    const first = forks.find((slot) => 'problem' in slot)
    if (!created && first && 'problem' in first) throw first.problem
    return c.json(
      {
        source: card(origin, source),
        forks: forks.map((slot) =>
          'machine' in slot
            ? {
                index: slot.index,
                id: slot.machine.id,
                machine: card(origin, slot.machine),
                ...(commands[slot.index] ? { command: commands[slot.index] } : {}),
              }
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
        // The copies whose command exited 0, so the one that worked is one read away
        ...(spec.commands
          ? {
              passed: forks.flatMap((slot) =>
                'machine' in slot && (commands[slot.index] as { exitCode?: number } | undefined)?.exitCode === 0
                  ? [slot.machine.id]
                  : [],
              ),
            }
          : {}),
        _links: linksOf(origin, { source: `${PATH}/${id}`, list: `${PATH}?status=running` }),
      },
      201,
    )
  }

  const remove: RouteHandler<Routes['remove']> = async (c) => {
    const { id } = c.req.valid('param')
    await rowOf(id)
    await pool.stop(id, 'requested', 'deleted')
    return c.json(card(originOf(c), await rowOf(id)), 200)
  }

  return { runtimes, list, get, create, update, fork, remove }
}
