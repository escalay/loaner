/** The commands table, and the SQL that makes it: one migration step per change, never edited once it has run. */
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const COMMAND_STATES = ['running', 'exited', 'killed', 'timed_out', 'lost', 'not_started'] as const
export type CommandState = (typeof COMMAND_STATES)[number]

/** The kit's run protocol: `running` until it ends, then `done` (it ran: read state and exitCode) or `failed`. */
export const statusOf = (state: CommandState): 'running' | 'done' | 'failed' =>
  state === 'running' ? 'running' : state === 'lost' || state === 'not_started' ? 'failed' : 'done'

export const commands = sqliteTable('commands', {
  id: text('id').primaryKey(),
  machineId: text('machine_id').notNull(),
  cmd: text('cmd').notNull(),
  cwd: text('cwd'),
  state: text('state', { enum: COMMAND_STATES }).notNull(),
  exitCode: integer('exit_code'),
  signal: text('signal'),
  interactive: integer('interactive', { mode: 'boolean' }).notNull(),
  timeoutSeconds: integer('timeout_seconds').notNull(),
  outputBytes: integer('output_bytes').notNull(),
  startedAt: text('started_at').notNull(),
  endedAt: text('ended_at'),
  endReason: text('end_reason'),
  /** Its machine's owner, so a list shows a key only its own. */
  owner: text('owner'),
})

export const COMMANDS_MIGRATIONS = [
  'create table if not exists commands (id text primary key, machine_id text not null, cmd text not null, cwd text, state text not null, exit_code integer, signal text, interactive integer not null, timeout_seconds integer not null, output_bytes integer not null, started_at text not null, ended_at text, end_reason text)',
  'create index if not exists commands_by_machine on commands (machine_id, started_at)',
  'alter table commands add column owner text',
] as const

export type CommandRow = typeof commands.$inferSelect
