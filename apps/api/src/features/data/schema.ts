/** What the data calls take, checked the same whether a page, an app or an agent sends them; and where rules are kept. */
import { z } from '@hono/zod-openapi'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { eq } from 'drizzle-orm'
import type { Db } from '../../kit/index.js'
import { OPERATORS } from './query.js'
import { checkRules, MAX_RULES, RULE_LEVELS, type Rule } from './rules.js'
import { MAX_OPS } from './store.js'

const field = z.string().min(1).max(200)
const path = z.string().min(1).max(1_000).openapi({ description: 'The document: collection/id.', example: 'tasks/t1' })
const data = z.record(z.string(), z.unknown()).openapi({ description: 'The document’s fields.' })
const ifVersion = z
  .number()
  .int()
  .min(0)
  .optional()
  .openapi({ description: 'The version you read; 0 for a document that must not exist yet.' })

export const OpSchema = z
  .discriminatedUnion('op', [
    z.object({ op: z.literal('set'), path, data, ifVersion }).openapi({ description: 'Writes the whole document.' }),
    z.object({ op: z.literal('create'), path, data }).openapi({ description: 'Writes it only if nothing is there.' }),
    z.object({ op: z.literal('merge'), path, data, ifVersion }).openapi({
      description:
        'Writes these fields, making the document if needed. {"__delete__": true} as a value takes a field out.',
    }),
    z.object({ op: z.literal('update'), path, data, ifVersion }).openapi({
      description: 'The same as merge, for a document that exists.',
    }),
    z.object({ op: z.literal('delete'), path, ifVersion }).openapi({ description: 'Deletes it.' }),
  ])
  .openapi('DataOp', { description: 'One change to a document.' })
export const OpsSchema = z.array(OpSchema).min(1).max(MAX_OPS)

export const QuerySchema = z
  .object({
    collection: z.string().min(1).max(1_000).openapi({ description: 'The collection.', example: 'tasks' }),
    where: z
      .array(z.object({ field, op: z.enum(OPERATORS), value: z.unknown() }))
      .max(10)
      .optional()
      .openapi({ description: 'Filters on top-level fields; a document must pass them all.' }),
    orderBy: z
      .object({ field, direction: z.enum(['asc', 'desc']).default('asc') })
      .optional()
      .openapi({ description: 'A top-level field to sort by. A sorted query answers one page.' }),
    limit: z.number().int().min(1).max(1_000).default(100),
    after: z.string().max(200).optional().openapi({ description: 'The `next` of the page before.' }),
  })
  .openapi('DataQuery', { description: 'Documents of one collection.' })

export const ReadSchema = z.object({
  reads: z
    .array(z.union([z.object({ doc: path }).strict(), QuerySchema]))
    .min(1)
    .max(64),
})
export const AcquireSchema = z.object({
  path,
  holder: z.string().min(1).max(200),
  ttlMs: z.number().int().default(30_000),
})

export const RulesSchema = z
  .array(
    z.object({
      path: z.string().max(1_000).openapi({
        description:
          'Where it holds, and everything under it: "" for everything, "votes", or "votes/{self}" for each person’s own.',
        example: 'votes',
      }),
      read: z.enum(RULE_LEVELS).optional(),
      write: z.enum(RULE_LEVELS).optional(),
    }),
  )
  .max(MAX_RULES)

const dataRules = sqliteTable('data_rules', {
  name: text('name').primaryKey(),
  rules: text('rules', { mode: 'json' }).$type<Rule[]>().notNull(),
})
export const DATA_MIGRATIONS = [
  'create table if not exists data_rules (name text primary key, rules text not null)',
] as const

export const rulesRepo = (db: Db) => ({
  get: async (name: string): Promise<Rule[]> =>
    (await db.select().from(dataRules).where(eq(dataRules.name, name)))[0]?.rules ?? [],
  set: async (name: string, rules: Rule[]) => {
    const row = { name, rules: checkRules(rules) }
    await db.insert(dataRules).values(row).onConflictDoUpdate({ target: dataRules.name, set: row })
    return row.rules
  },
  remove: (name: string) => db.delete(dataRules).where(eq(dataRules.name, name)),
})
export type RulesRepo = ReturnType<typeof rulesRepo>
