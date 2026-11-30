/**
 * Saved machines: a row each in the database (the only queries live here too, beside the files they describe) and the
 * machine's memory in `<dir>/<id>.snap`. A snapshot starts any number of machines, each a copy at the moment it was saved.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { and, desc, eq, lt, or } from 'drizzle-orm'
import { newId, ProblemError, type Db } from '../../kit/index.js'
import type { MachinePool } from '../machines/pool.js'
import { snapshots, type SnapshotRow } from './schema.js'

export type SnapshotPosition = { createdAt: string; id: string }

export const snapshotStore = (db: Db, dir: string) => {
  mkdirSync(dir, { recursive: true })
  const fileOf = (id: string) => join(dir, `${id}.snap`)
  const get = async (id: string) => (await db.select().from(snapshots).where(eq(snapshots.id, id)))[0]

  return {
    get,
    list: ({ after, limit, owner }: { after?: SnapshotPosition; limit: number; owner?: string }) =>
      db
        .select()
        .from(snapshots)
        .where(
          and(
            owner !== undefined ? eq(snapshots.owner, owner) : undefined,
            after
              ? or(
                  lt(snapshots.createdAt, after.createdAt),
                  and(eq(snapshots.createdAt, after.createdAt), lt(snapshots.id, after.id)),
                )
              : undefined,
          ),
        )
        .orderBy(desc(snapshots.createdAt), desc(snapshots.id))
        .limit(limit + 1),

    /** Saves a running machine. It keeps running; commands still going on it may make the save wait or refuse. */
    save: async (pool: MachinePool, machineId: string, name: string): Promise<SnapshotRow> => {
      const bytes = await pool.save(machineId, 'snapshot')
      const machine = (await pool.row(machineId))!
      const row: SnapshotRow = {
        id: newId('snp'),
        name,
        machineId,
        distro: machine.distro,
        memoryMiB: machine.memoryMiB,
        cpus: machine.cpus,
        bytes: bytes.byteLength,
        createdAt: new Date().toISOString(),
        owner: machine.owner,
        networked: (JSON.parse(machine.network) as { mode: string }).mode !== 'off',
        runtime: machine.runtime,
      }
      writeFileSync(fileOf(row.id), bytes)
      await db.insert(snapshots).values(row)
      await pool.events.emit('snapshot.saved', {
        subject: row.id,
        scope: machineId,
        owner: row.owner,
        data: { name, bytes: row.bytes },
      })
      return row
    },

    /** What a new machine needs to start from a snapshot. */
    source: async (id: string) => {
      const row = await get(id)
      if (!row) throw new ProblemError('not_found', { detail: `No snapshot ${id}. GET /api/v1/snapshots lists them.` })
      return {
        id,
        bytes: new Uint8Array(readFileSync(fileOf(id))),
        distro: row.distro,
        memoryMiB: row.memoryMiB,
        cpus: row.cpus,
        owner: row.owner,
        networked: row.networked,
        runtime: row.runtime,
      }
    },

    /** Deletes a snapshot, and lets its driver free what it kept for it (a docker image). */
    remove: async (pool: MachinePool, id: string) => {
      const row = await get(id)
      if (row) {
        const bytes = new Uint8Array(readFileSync(fileOf(id)))
        await pool.discard(row.runtime, bytes).catch(() => undefined)
      }
      await db.delete(snapshots).where(eq(snapshots.id, id))
      rmSync(fileOf(id), { force: true })
    },
  }
}

export type SnapshotStore = ReturnType<typeof snapshotStore>
