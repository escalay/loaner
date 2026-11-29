/** The machines table, and the SQL that makes it: one migration step per change, never edited once it has run. */
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/**
 * Why a machine ended: `requested` (DELETE), `idle` (past its ttl), `boot_failed`, `crashed` (it ended on its own),
 * `server_restart` (the server went while it ran), `server_shutdown` (the server stopped it on the way down).
 */
export const STOP_REASONS = [
  'requested',
  'idle',
  'boot_failed',
  'crashed',
  'server_restart',
  'server_shutdown',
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
  ttlMinutes: integer('ttl_minutes').notNull(),
  createdAt: text('created_at').notNull(),
  lastActiveAt: text('last_active_at').notNull(),
  endedAt: text('ended_at'),
  /** Why it ended, one of STOP_REASONS; `endReason` says it in words. */
  stopReason: text('stop_reason', { enum: STOP_REASONS }),
  endReason: text('end_reason'),
})

export const MACHINES_MIGRATIONS = [
  'create table if not exists machines (id text primary key, name text, status text not null, distro text not null, memory_mib integer not null, cpus integer not null, from_snapshot text, ttl_minutes integer not null, created_at text not null, last_active_at text not null, ended_at text, end_reason text)',
  'alter table machines add column stop_reason text',
] as const

export type MachineRow = typeof machines.$inferSelect
export type MachineStatus = MachineRow['status']
