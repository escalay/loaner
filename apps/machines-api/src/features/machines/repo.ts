/** Machines in the database: the only place they are queried, and nothing about HTTP or kernels. */
import { and, desc, eq, inArray, lt, or } from 'drizzle-orm'
import type { Db } from '../../kit/index.js'
import { machines, type MachineRow, type MachineStatus } from './schema.js'

/** Where a page ends: the last machine's time and id, so two made at once never swap pages. */
export type MachinePosition = { createdAt: string; id: string }

export const machinesRepo = (db: Db) => ({
  list: ({ after, limit, status }: { after?: MachinePosition; limit: number; status?: MachineStatus }) =>
    db
      .select()
      .from(machines)
      .where(
        and(
          status ? eq(machines.status, status) : undefined,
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
  /** The machines a crash or restart left marked live: none of them is, any more. */
  live: () =>
    db
      .select()
      .from(machines)
      .where(inArray(machines.status, ['booting', 'running'])),
})

export type MachinesRepo = ReturnType<typeof machinesRepo>
