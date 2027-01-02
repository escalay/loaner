/** The deployments table: an app put on a machine of its own, built, started and shared, by name. */
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const DEPLOYMENT_STATUSES = ['waiting', 'building', 'ready', 'failed'] as const
export const DEPLOYMENT_KINDS = ['preview', 'app'] as const
export const DEPLOYMENT_STEPS = ['upload', 'machine', 'source', 'detect', 'install', 'build', 'start', 'share'] as const

export type DeploymentSource =
  | { type: 'archive' }
  | { type: 'git'; url: string; ref?: string; path?: string }
  | { type: 'machine'; machine: string; path: string }

export const deployments = sqliteTable('deployments', {
  name: text('name').primaryKey(),
  kind: text('kind', { enum: DEPLOYMENT_KINDS }).notNull(),
  owner: text('owner'),
  /** `waiting` for its upload, `building`, `ready` (served at its URL), or `failed` (`step` and `error` say why). */
  status: text('status', { enum: DEPLOYMENT_STATUSES }).notNull(),
  step: text('step', { enum: DEPLOYMENT_STEPS }),
  error: text('error'),
  /** What it was taken to be: next, astro, vite, node, static or loaner.json. */
  framework: text('framework'),
  machineId: text('machine_id'),
  /** Its shared port's slug, once served. */
  slug: text('slug'),
  port: integer('port'),
  /** Where its code comes from; a git token is never kept. */
  source: text('source', { mode: 'json' }).$type<DeploymentSource>().notNull(),
  /** Its environment for build and start: the names are shown, the values never. */
  env: text('env', { mode: 'json' }).$type<Record<string, string>>().notNull(),
  ttlMinutes: integer('ttl_minutes'),
  /** Its machine's memory, when the deploy asked for one (else the server's DEPLOY_MEMORY_MIB). */
  memoryMiB: integer('memory_mib'),
  /** The sha256 of its upload link's token, and when the link stops working: no key needed to send code there. */
  uploadToken: text('upload_token'),
  uploadExpires: text('upload_expires'),
  /** The sha256 of the token its server reaches its database with, once a deploy asked for one (`data: true`). */
  dataToken: text('data_token'),
  /** What it runs to serve, kept so it can be started again when it exits or after a restart. */
  startCmd: text('start_cmd'),
  /** The command each step ran, by step: their output stays readable with read_output. */
  commands: text('commands', { mode: 'json' }).$type<Record<string, string>>().notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const DEPLOYMENTS_MIGRATIONS = [
  'create table if not exists deployments (name text primary key, kind text not null, owner text, status text not null, step text, error text, framework text, machine_id text, slug text, port integer, source text not null, env text not null, ttl_minutes integer, commands text not null, created_at text not null, updated_at text not null)',
  'alter table deployments add column start_cmd text',
  'alter table deployments add column memory_mib integer',
  'alter table deployments add column upload_token text; alter table deployments add column upload_expires text',
  'alter table deployments add column data_token text',
] as const

export type DeploymentRow = typeof deployments.$inferSelect
