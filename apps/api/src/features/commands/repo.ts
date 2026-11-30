/** Commands in the database: the only place they are queried, and nothing about HTTP or processes. */
import { and, desc, eq, lt, or } from 'drizzle-orm'
import type { Db } from '../../kit/index.js'
import { commands, type CommandRow, type CommandState } from './schema.js'

export type CommandPosition = { startedAt: string; id: string }

export const commandsRepo = (db: Db) => ({
  list: ({
    after,
    limit,
    machineId,
    state,
    owner,
  }: {
    after?: CommandPosition
    limit: number
    machineId?: string
    state?: CommandState
    /** Only this owner's (a made key sees only its own). */
    owner?: string
  }) =>
    db
      .select()
      .from(commands)
      .where(
        and(
          machineId ? eq(commands.machineId, machineId) : undefined,
          state ? eq(commands.state, state) : undefined,
          owner !== undefined ? eq(commands.owner, owner) : undefined,
          after
            ? or(
                lt(commands.startedAt, after.startedAt),
                and(eq(commands.startedAt, after.startedAt), lt(commands.id, after.id)),
              )
            : undefined,
        ),
      )
      .orderBy(desc(commands.startedAt), desc(commands.id))
      .limit(limit + 1),
  get: async (id: string) => (await db.select().from(commands).where(eq(commands.id, id)))[0],
  insert: (row: CommandRow) => db.insert(commands).values(row),
  update: (id: string, change: Partial<Omit<CommandRow, 'id'>>) =>
    db.update(commands).set(change).where(eq(commands.id, id)),
  running: () => db.select().from(commands).where(eq(commands.state, 'running')),
})

export type CommandsRepo = ReturnType<typeof commandsRepo>
