/** Templates in the database: the only place they are queried. */
import { desc, eq } from 'drizzle-orm'
import type { Db } from '../../kit/index.js'
import { templates, type TemplateRow } from './schema.js'

export const templatesRepo = (db: Db) => ({
  get: async (name: string) => (await db.select().from(templates).where(eq(templates.name, name)))[0],
  list: (owner?: string) =>
    db
      .select()
      .from(templates)
      .where(owner === undefined ? undefined : eq(templates.owner, owner))
      .orderBy(desc(templates.createdAt)),
  insert: (row: TemplateRow) => db.insert(templates).values(row),
  update: (name: string, change: Partial<Omit<TemplateRow, 'name'>>) =>
    db.update(templates).set(change).where(eq(templates.name, name)),
  remove: (name: string) => db.delete(templates).where(eq(templates.name, name)),
})

export type TemplatesRepo = ReturnType<typeof templatesRepo>
