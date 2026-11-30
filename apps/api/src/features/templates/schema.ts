/** The templates table: what machines can start from beside a distro's own image, and how far each one's build got. */
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const TEMPLATE_STATUSES = ['building', 'ready', 'failed'] as const

export const templates = sqliteTable('templates', {
  name: text('name').primaryKey(),
  image: text('image'),
  dockerfile: text('dockerfile'),
  status: text('status', { enum: TEMPLATE_STATUSES }).notNull(),
  /** Why its build failed: the build's own last lines. */
  error: text('error'),
  /** What its machines run (`debian` for Debian and Ubuntu bases, `alpine`), once built. */
  distro: text('distro'),
  owner: text('owner'),
  createdAt: text('created_at').notNull(),
  readyAt: text('ready_at'),
})

export const TEMPLATES_MIGRATIONS = [
  'create table if not exists templates (name text primary key, image text, dockerfile text, status text not null, error text, distro text, owner text, created_at text not null, ready_at text)',
] as const

export type TemplateRow = typeof templates.$inferSelect
