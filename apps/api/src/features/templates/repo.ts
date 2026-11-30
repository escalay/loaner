/** Templates in the database: the only place they are queried. */
import { desc, eq, or } from 'drizzle-orm'
import type { Db } from '../../kit/index.js'
import { templates, type TemplateRow } from './schema.js'

export const templatesRepo = (db: Db) => ({
  get: async (name: string) => (await db.select().from(templates).where(eq(templates.name, name)))[0],
  /** Everything for an owner that sees all (undefined), else theirs and the built-in ones. */
  list: (owner?: string) =>
    db
      .select()
      .from(templates)
      .where(owner === undefined ? undefined : or(eq(templates.owner, owner), eq(templates.builtin, true)))
      .orderBy(desc(templates.createdAt)),
  insert: (row: TemplateRow) => db.insert(templates).values(row),
  update: (name: string, change: Partial<Omit<TemplateRow, 'name'>>) =>
    db.update(templates).set(change).where(eq(templates.name, name)),
  remove: (name: string) => db.delete(templates).where(eq(templates.name, name)),
})

export type TemplatesRepo = ReturnType<typeof templatesRepo>
