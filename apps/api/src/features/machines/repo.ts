/** Machines in the database: the only place they are queried, and nothing about HTTP or kernels. */
import { and, desc, eq, inArray, lt, or, sql } from 'drizzle-orm'
import type { Db } from '../../kit/index.js'
import { machines, type Labels, type MachineRow, type MachineStatus } from './schema.js'

/** Where a page ends: the last machine's time and id, so two made at once never swap pages. */
export type MachinePosition = { createdAt: string; id: string }

export const machinesRepo = (db: Db) => ({
  list: ({
    after,
    limit,
    status,
    name,
    labels = {},
    forkedFrom,
    owner,
  }: {
    after?: MachinePosition
    limit: number
    status?: MachineStatus
    name?: string
    /** Every one of these labels, with these values. */
    labels?: Labels
    /** Only the copies forked from this machine. */
    forkedFrom?: string
    /** Only this owner's (a made key sees only its own). */
    owner?: string
  }) =>
    db
      .select()
      .from(machines)
      .where(
        and(
          status ? eq(machines.status, status) : undefined,
          name ? eq(machines.name, name) : undefined,
          forkedFrom ? eq(machines.forkedFrom, forkedFrom) : undefined,
          owner !== undefined ? eq(machines.owner, owner) : undefined,
          ...Object.entries(labels).map(
            ([key, value]) => sql`json_extract(${machines.labels}, ${`$."${key}"`}) = ${value}`,
          ),
          after
            ? or(
                lt(machines.createdAt, after.createdAt),
                and(eq(machines.createdAt, after.createdAt), lt(machines.id, after.id)),
              )
            : undefined,
        ),
      )
      .orderBy(desc(machines.createdAt), desc(machines.id))
      .limit(limit + 1),
  get: async (id: string) => (await db.select().from(machines).where(eq(machines.id, id)))[0],
  insert: (row: MachineRow) => db.insert(machines).values(row),
  update: (id: string, change: Partial<Omit<MachineRow, 'id'>>) =>
    db.update(machines).set(change).where(eq(machines.id, id)),
  /** The live machine with this name, if one has it (a name is one live machine's at a time). */
  liveNamed: async (name: string) =>
    (
      await db
        .select()
        .from(machines)
        .where(and(eq(machines.name, name), inArray(machines.status, ['booting', 'running'])))
    )[0],
  /** The machines a crash or restart left marked live: none of them is, any more. */
  live: () =>
    db
      .select()
      .from(machines)
      .where(inArray(machines.status, ['booting', 'running'])),
})

export type MachinesRepo = ReturnType<typeof machinesRepo>
