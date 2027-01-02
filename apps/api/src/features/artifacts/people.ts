/**
 * The people of an artifact: its owner, and whoever was invited by name. Each gets personal links that open the
 * artifact as them, on any device, until they are taken off. Only a link's hash is kept, so one is shown once.
 */
import { createHash } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { newId, ProblemError, randomLetters, type Db } from '../../kit/index.js'
import type { PersonLevel } from '../data/rules.js'

const people = sqliteTable('artifact_people', {
  id: text('id').primaryKey(),
  artifact: text('artifact').notNull(),
  name: text('name').notNull(),
  level: text('level').$type<Exclude<PersonLevel, 'view'>>().notNull(),
  owner: integer('owner', { mode: 'boolean' }).notNull(),
  createdAt: text('created_at').notNull(),
  seenAt: text('seen_at'),
  /** Kept after they are taken off, so what they wrote still has a name. */
  removedAt: text('removed_at'),
})
const links = sqliteTable('artifact_links', {
  hash: text('hash').primaryKey(),
  person: text('person').notNull(),
  createdAt: text('created_at').notNull(),
})
export const PEOPLE_MIGRATION =
  'create table if not exists artifact_people (id text primary key, artifact text not null, name text not null, level text not null, owner integer not null, created_at text not null, seen_at text, removed_at text); create index if not exists artifact_people_by_artifact on artifact_people (artifact); create unique index if not exists artifact_people_owner on artifact_people (artifact) where owner = 1; create table if not exists artifact_links (hash text primary key, person text not null, created_at text not null); create index if not exists artifact_links_by_person on artifact_links (person)'

export type Person = typeof people.$inferSelect
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex')
const TOKEN = /^[a-z0-9]{40}$/
const MAX_PEOPLE = 500
const SEEN_EVERY_MS = 60_000
const PASS_MS = 3 * 60_000

export const createPeople = (db: Db) => {
  const list = (artifact: string) =>
    db
      .select()
      .from(people)
      .where(and(eq(people.artifact, artifact), isNull(people.removedAt)))
      .orderBy(desc(people.owner), asc(people.createdAt), asc(people.id))
  const add = async (row: Pick<Person, 'artifact' | 'name' | 'level' | 'owner'>) => {
    const person: Person = {
      ...row,
      id: newId('prs'),
      createdAt: new Date().toISOString(),
      seenAt: null,
      removedAt: null,
    }
    await db.insert(people).values(person).onConflictDoNothing()
    return person
  }

  /** Short-lived stand-ins for a link, for Loaner's own browser: they leave no trace on the person. */
  const passes = new Map<string, { person: string; until: number }>()

  return {
    list,
    /** Opens the artifact as this person for a few minutes, like a link of theirs. */
    pass: (person: string) => {
      for (const [token, { until }] of passes) if (until < Date.now()) passes.delete(token)
      const token = randomLetters(40).toLowerCase()
      passes.set(token, { person, until: Date.now() + PASS_MS })
      return token
    },
    /** The owner as a person, made the first time something needs them. */
    owner: async (artifact: string) => {
      const find = async () =>
        (
          await db
            .select()
            .from(people)
            .where(and(eq(people.artifact, artifact), eq(people.owner, true)))
        )[0]
      const known = await find()
      if (known) return known
      await add({ artifact, name: 'Owner', level: 'admin', owner: true })
      return (await find())!
    },
    get: async (artifact: string, id: string) =>
      (
        await db
          .select()
          .from(people)
          .where(and(eq(people.artifact, artifact), eq(people.id, id), isNull(people.removedAt)))
      )[0],
    invite: async (artifact: string, name: string, level: Person['level']) => {
      const all = await list(artifact)
      const same = all.find((one) => one.name.toLowerCase() === name.toLowerCase())
      if (same)
        throw new ProblemError('conflict', {
          detail: `${same.name} is invited already (${same.id}): make another link for them, or use a name that tells the two apart.`,
          extensions: { person: same.id },
        })
      if (all.length >= MAX_PEOPLE)
        throw new ProblemError('unprocessable', {
          detail: `An artifact has at most ${MAX_PEOPLE} people: take some off first.`,
        })
      return add({ artifact, name, level, owner: false })
    },
    change: (id: string, change: Partial<Pick<Person, 'name' | 'level'>>) =>
      db.update(people).set(change).where(eq(people.id, id)),
    /** A new link's token, which is never kept and can't be shown again. */
    link: async (person: string) => {
      const token = randomLetters(40).toLowerCase()
      await db.insert(links).values({ hash: hashOf(token), person, createdAt: new Date().toISOString() })
      return token
    },
    /** Whose link this is, on this artifact; undefined once they are taken off. */
    byToken: async (artifact: string, token: string) => {
      if (!TOKEN.test(token)) return undefined
      const pass = passes.get(token)
      if (pass)
        return pass.until < Date.now() ? undefined : (await list(artifact)).find((one) => one.id === pass.person)
      const [found] = await db
        .select({ person: people })
        .from(links)
        .innerJoin(people, eq(links.person, people.id))
        .where(and(eq(links.hash, hashOf(token)), eq(people.artifact, artifact), isNull(people.removedAt)))
      const person = found?.person
      if (person && Date.now() - Date.parse(person.seenAt ?? '1970-01-01') > SEEN_EVERY_MS)
        await db.update(people).set({ seenAt: new Date().toISOString() }).where(eq(people.id, person.id))
      return person
    },
    /** Their names, also of people taken off since. */
    names: async (artifact: string, ids: string[]) =>
      ids.length
        ? db
            .select({ id: people.id, name: people.name })
            .from(people)
            .where(and(eq(people.artifact, artifact), inArray(people.id, ids)))
        : [],
    /** Takes someone off: every link of theirs stops at once. */
    remove: async (id: string) => {
      await db.delete(links).where(eq(links.person, id))
      await db.update(people).set({ removedAt: new Date().toISOString() }).where(eq(people.id, id))
    },
    /** Ends every link of someone who stays, so only new ones work. */
    endLinks: (id: string) => db.delete(links).where(eq(links.person, id)),
    forget: async (artifact: string) => {
      const ids = db.select({ id: people.id }).from(people).where(eq(people.artifact, artifact))
      await db.delete(links).where(inArray(links.person, ids))
      await db.delete(people).where(eq(people.artifact, artifact))
    },
  }
}
export type People = ReturnType<typeof createPeople>
