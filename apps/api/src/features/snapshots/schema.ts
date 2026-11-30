/** The snapshots table: saved machines, whose bytes live in files beside the database. */
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { RUNTIMES } from '../../drivers/index.js'

export const snapshots = sqliteTable('snapshots', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  machineId: text('machine_id').notNull(),
  distro: text('distro').notNull(),
  memoryMiB: integer('memory_mib').notNull(),
  cpus: integer('cpus').notNull(),
  bytes: integer('bytes').notNull(),
  createdAt: text('created_at').notNull(),
  owner: text('owner'),
  /** Whether the machine had a network device: a copy must have one too (unkernel restores the device as it was). */
  networked: integer('networked', { mode: 'boolean' }).notNull().default(true),
  /** What ran the machine: a snapshot restores only on the same runtime. */
  runtime: text('runtime', { enum: RUNTIMES }).notNull().default('wasm'),
})

export const SNAPSHOTS_MIGRATIONS = [
  'create table if not exists snapshots (id text primary key, name text not null, machine_id text not null, distro text not null, memory_mib integer not null, cpus integer not null, bytes integer not null, created_at text not null)',
  'alter table snapshots add column owner text',
  'alter table snapshots add column networked integer not null default 1',
  "alter table snapshots add column runtime text not null default 'wasm'",
] as const

export type SnapshotRow = typeof snapshots.$inferSelect
