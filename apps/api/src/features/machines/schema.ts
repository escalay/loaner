/** The machines table, and the SQL that makes it: one migration step per change, never edited once it has run. */
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { RUNTIMES } from '../../drivers/index.js'

/**
 * Why a machine ended: `requested` (DELETE), `idle` (past its ttl), `boot_failed`, `crashed` (it ended on its own),
 * `server_restart` (the server went while it ran), `server_shutdown` (the server stopped it on the way down),
 * `disk_full` (it wrote past its `diskMiB`).
 */
export const STOP_REASONS = [
  'requested',
  'idle',
  'boot_failed',
  'crashed',
  'server_restart',
  'server_shutdown',
  'disk_full',
] as const
export type StopReason = (typeof STOP_REASONS)[number]

export const machines = sqliteTable('machines', {
  id: text('id').primaryKey(),
  name: text('name'),
  /** booting → running → stopped (asked, or idle too long) or lost (it crashed, or the server restarted). */
  status: text('status', { enum: ['booting', 'running', 'stopped', 'lost'] }).notNull(),
  distro: text('distro').notNull(),
  memoryMiB: integer('memory_mib').notNull(),
  cpus: integer('cpus').notNull(),
  fromSnapshot: text('from_snapshot'),
  /** The machine it is a copy of (a fork). */
  forkedFrom: text('forked_from'),
  /** Who made it (a key's name, a person's email); null while auth is open. A made key sees only its own. */
  owner: text('owner'),
  ttlMinutes: integer('ttl_minutes').notNull(),
  /** Its labels as a JSON object of strings: `{"team":"web"}`. */
  labels: text('labels').notNull().default('{}'),
  createdAt: text('created_at').notNull(),
  lastActiveAt: text('last_active_at').notNull(),
  endedAt: text('ended_at'),
  /** Why it ended, one of STOP_REASONS; `endReason` says it in words. */
  stopReason: text('stop_reason', { enum: STOP_REASONS }),
  endReason: text('end_reason'),
  /** Its network policy as JSON (`{"mode":"open","allow":[],"deny":[]}`). */
  network: text('network').notNull().default('{"mode":"open","allow":[],"deny":[]}'),
  /** What runs it (`drivers/`): every machine so far is `wasm`. */
  runtime: text('runtime', { enum: RUNTIMES }).notNull().default('wasm'),
  /** How its driver finds it again after a restart (a container's id), for drivers that can. */
  handle: text('handle'),
  /** The most it may write to its disk, where its runtime can tell (`capabilities.diskQuota`). */
  diskMiB: integer('disk_mib').notNull().default(10240),
  /** The template it started from, if any. */
  template: text('template'),
})

export const MACHINES_MIGRATIONS = [
  'create table if not exists machines (id text primary key, name text, status text not null, distro text not null, memory_mib integer not null, cpus integer not null, from_snapshot text, ttl_minutes integer not null, created_at text not null, last_active_at text not null, ended_at text, end_reason text)',
  'alter table machines add column stop_reason text',
  // A name is one live machine's at a time: a stopped machine's name is free again
  "alter table machines add column labels text not null default '{}'; create unique index if not exists machines_live_name on machines (name) where name is not null and status in ('booting', 'running')",
  'alter table machines add column forked_from text',
  'alter table machines add column owner text; create index if not exists machines_by_owner on machines (owner, status)',
  `alter table machines add column network text not null default '{"mode":"open","allow":[],"deny":[]}'`,
  "alter table machines add column runtime text not null default 'wasm'",
  'alter table machines add column handle text',
  'alter table machines add column disk_mib integer not null default 10240',
  'alter table machines add column template text',
] as const

export type MachineRow = typeof machines.$inferSelect
export type Labels = Record<string, string>

/** A label's key: lowercase letters, digits and `._/-`, up to 63; its value up to 63 printable characters. */
export const LABEL_KEY = /^[a-z0-9][a-z0-9._/-]{0,62}$/
export const LABEL_VALUE = /^[\x20-\x7e]{0,63}$/
export const MAX_LABELS = 20

export const labelsOf = (row: Pick<MachineRow, 'labels'>): Labels => JSON.parse(row.labels) as Labels
export type MachineStatus = MachineRow['status']
