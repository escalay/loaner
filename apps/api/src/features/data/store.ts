/**
 * A small document database for each artifact or deployed app, in an SQLite file of its own: apart from Loaner's, so
 * an update that is rolled back never undoes what people wrote. Every change gives a document a new, greater version;
 * a batch is written whole or not at all. Before the first change of a day the file is copied, and a week of copies is
 * kept.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ProblemError } from '../../kit/index.js'
import { collectionOf, collectionPath, documentPath, idOf } from './paths.js'
import { matches, sorted, type Filter, type Order } from './query.js'
import { accessTo, type Rule, type Viewer } from './rules.js'

export const MAX_DOCUMENT_BYTES = 256 * 1024
export const MAX_DOCUMENTS = 25_000
export const MAX_OPS = 50
export const DEFAULT_MAX_BYTES = 100 * 1024 * 1024
const MAX_DEPTH = 32
const KEPT_COPIES = 7
const MAX_OPEN = 64
const MAX_RECENT_BYTES = 128 * 1024 * 1024

export type Fields = Record<string, unknown>
export interface Doc {
  id: string
  path: string
  data: Fields
  version: number
  updatedAt: string
  /** The id of whoever made it; null for an app's server. */
  by: string | null
}
export type Op =
  | { op: 'set' | 'merge' | 'update' | 'create'; path: string; data: Fields; ifVersion?: number }
  | { op: 'delete'; path: string; ifVersion?: number }
export interface Reader {
  viewer: Viewer
  rules: Rule[]
}
export interface Written {
  path: string
  /** Null once deleted. */
  version: number | null
}

const SCHEMA = `
  create table if not exists documents (path text primary key, collection text not null, data text not null, bytes integer not null, version integer not null, updated_at text not null, by text) without rowid;
  create index if not exists documents_by_collection on documents (collection, path);
  create table if not exists leases (path text primary key, holder text not null, until integer not null) without rowid;
    create table if not exists counter (only integer primary key check (only = 1), version integer not null, documents integer not null, bytes integer not null);
  insert or ignore into counter values (1, 0, 0, 0);
  create trigger if not exists documents_added after insert on documents begin update counter set documents = documents + 1, bytes = bytes + new.bytes; end;
  create trigger if not exists documents_changed after update on documents begin update counter set bytes = bytes - old.bytes + new.bytes; end;
  create trigger if not exists documents_removed after delete on documents begin update counter set documents = documents - 1, bytes = bytes - old.bytes; end;`

interface Row {
  path: string
  data: string
  bytes: number
  version: number
  updated_at: string
  by: string | null
}
const docOf = (row: Row): Doc => ({
  id: idOf(row.path),
  path: row.path,
  data: JSON.parse(row.data) as Fields,
  version: row.version,
  updatedAt: row.updated_at,
  by: row.by,
})

const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isDelete = (value: unknown) => isObject(value) && value['__delete__'] === true && Object.keys(value).length === 1

/** `change` laid over `data`, objects inside objects too; a `{"__delete__": true}` takes its field out. */
export const merged = (data: Fields, change: Fields): Fields => {
  const next = new Map(Object.entries(data))
  for (const [key, value] of Object.entries(change)) {
    if (isDelete(value)) next.delete(key)
    else if (isObject(value)) next.set(key, merged(isObject(next.get(key)) ? (next.get(key) as Fields) : {}, value))
    else next.set(key, value)
  }
  return Object.fromEntries(next)
}

const depthOf = (value: unknown): number =>
  typeof value === 'object' && value !== null
    ? 1 + Object.values(value).reduce<number>((most, one) => Math.max(most, depthOf(one)), 0)
    : 0

const full = (detail: string) => new ProblemError('unprocessable', { detail, extensions: { reason: 'quota_exceeded' } })
const today = () => new Date().toISOString().slice(0, 10)

export const createDataStore = ({ dir, maxBytes = DEFAULT_MAX_BYTES }: { dir: string; maxBytes?: number }) => {
  const open = new Map<string, DatabaseSync>()
  const listeners = new Map<string, Set<(paths: string[]) => void>>()
  const fileOf = (name: string) => join(dir, `${name}.sqlite`)
  const copiesOf = (name: string) => join(dir, 'copies', name)

  const close = (name: string) => {
    open.get(name)?.close()
    open.delete(name)
  }
  const databaseOf = (name: string) => {
    const known = open.get(name)
    if (known) {
      // The least recently used is the first of the map
      open.delete(name)
      open.set(name, known)
      return known
    }
    mkdirSync(dir, { recursive: true })
    const db = new DatabaseSync(fileOf(name))
    db.exec('pragma busy_timeout = 250; pragma journal_mode = wal; pragma synchronous = normal')
    db.exec(SCHEMA)
    open.set(name, db)
    if (open.size > MAX_OPEN) close(open.keys().next().value!)
    return db
  }
  /** Nothing written yet means no file: reading makes none. */
  const reading = (name: string) => (open.has(name) || existsSync(fileOf(name)) ? databaseOf(name) : undefined)

  const copyOnceADay = (name: string, db: DatabaseSync) => {
    const copies = copiesOf(name)
    const copy = join(copies, `${today()}.sqlite`)
    if (existsSync(copy)) return
    mkdirSync(copies, { recursive: true })
    db.exec(`vacuum into '${copy.replaceAll("'", "''")}'`)
    for (const old of readdirSync(copies).sort().slice(0, -KEPT_COPIES)) rmSync(join(copies, old))
  }

  const sizeOf = (db: DatabaseSync) =>
    db.prepare('select documents, bytes from counter').get() as {
      documents: number
      bytes: number
    }
  const rowAt = (db: DatabaseSync, path: string) =>
    db.prepare('select path, data, bytes, version, updated_at, by from documents where path = ?').get(path) as
      | Row
      | undefined
  const nextVersion = (db: DatabaseSync) =>
    (db.prepare('update counter set version = version + 1 returning version').get() as { version: number }).version

  /**
   * Collections as they were last read, the one read longest ago first: many people following one page ask for the same
   * documents, and reading a big collection from the file each time would hold up the whole server.
   */
  const recent = new Map<string, { docs: Doc[]; bytes: number }>()
  let recentBytes = 0
  const forgetCollection = (key: string) => {
    recentBytes -= recent.get(key)?.bytes ?? 0
    recent.delete(key)
  }
  const documentsOf = (name: string, collection: string): Doc[] => {
    const key = `${name}/${collection}`
    const known = recent.get(key)
    if (known) {
      recent.delete(key)
      recent.set(key, known)
      return known.docs
    }
    const rows = (reading(name)
      ?.prepare('select path, data, bytes, version, updated_at, by from documents where collection = ? order by path')
      .all(collection) ?? []) as unknown as Row[]
    const docs = rows.map(docOf)
    const bytes = rows.reduce((sum, row) => sum + row.bytes, 0)
    recent.set(key, { docs, bytes })
    recentBytes += bytes
    while (recentBytes > MAX_RECENT_BYTES && recent.size > 1) forgetCollection(recent.keys().next().value!)
    return docs
  }

  const changed = (name: string, paths: string[]) => {
    if (paths.length) for (const path of paths) forgetCollection(`${name}/${collectionOf(path)}`)
    else for (const key of recent.keys()) if (key.startsWith(`${name}/`)) forgetCollection(key)
    for (const listener of listeners.get(name) ?? []) listener(paths)
  }

  /** Does `work` whole or not at all. */
  const atOnce = <T>(db: DatabaseSync, work: () => T) => {
    db.exec('begin immediate')
    try {
      const result = work()
      db.exec('commit')
      return result
    } catch (error) {
      db.exec('rollback')
      throw error
    }
  }

  /** Writes a document; `by` counts only for one that wasn't there: changing it makes nobody else its creator. */
  const put = (db: DatabaseSync, path: string, data: Fields, by: string | null) => {
    if (depthOf(data) > MAX_DEPTH)
      throw new ProblemError('bad_request', { detail: `${path} is nested over ${MAX_DEPTH} levels deep.` })
    const text = JSON.stringify(data)
    const bytes = Buffer.byteLength(text)
    if (bytes > MAX_DOCUMENT_BYTES)
      throw new ProblemError('payload_too_large', {
        detail: `${path} would be ${Math.ceil(bytes / 1024)} KiB, and a document holds ${MAX_DOCUMENT_BYTES / 1024}: split it into several.`,
      })
    const version = nextVersion(db)
    db.prepare(
      'insert into documents (path, collection, data, bytes, version, updated_at, by) values (?, ?, ?, ?, ?, ?, ?) on conflict (path) do update set data = excluded.data, bytes = excluded.bytes, version = excluded.version, updated_at = excluded.updated_at',
    ).run(path, collectionOf(path), text, bytes, version, new Date().toISOString(), by)
    return version
  }

  const apply = (db: DatabaseSync, op: Op, { viewer, rules }: Reader, strict: boolean): Written => {
    const path = documentPath(op.path)
    const row = rowAt(db, path)
    if (row && !accessTo(rules, viewer, path, row.by).write && accessTo(rules, viewer, path).write)
      throw new ProblemError('forbidden', {
        detail: `${path} was made by someone else, and its rules let only them or an owner change it.`,
      })
    if (!accessTo(rules, viewer, path, row?.by).write)
      throw new ProblemError('forbidden', {
        detail:
          viewer.level === 'admin'
            ? `${path} belongs to one person, and its rules let nobody else write it, owners included.`
            : `${path} can't be written here: its rules ask for more than ${viewer.level === 'view' ? 'the link alone, which only reads' : 'being invited: an owner, or the person it belongs to'}.`,
      })
    if (op.ifVersion !== undefined ? op.ifVersion !== (row?.version ?? 0) : strict && row && op.op !== 'create')
      throw new ProblemError('conflict', {
        detail:
          op.ifVersion === undefined
            ? `${path} exists, at version ${row!.version}: read it, then send ifVersion ${row!.version} so nobody's change is lost. Nothing was written.`
            : `${path} ${row ? `is at version ${row.version}` : 'doesn’t exist'}, not ${op.ifVersion}: read it again and redo the change. Nothing was written.`,
        extensions: { path, version: row?.version ?? null },
      })
    if (op.op === 'delete') {
      db.prepare('delete from documents where path = ?').run(path)
      return { path, version: null }
    }
    if (op.op === 'create' && row)
      throw new ProblemError('conflict', {
        detail: `${path} is there already. Nothing was written.`,
        extensions: { path, version: row.version, reason: 'already_exists' },
      })
    if (op.op === 'update' && !row)
      throw new ProblemError('not_found', {
        detail: `${path} doesn't exist, and update changes only what does: use merge or set.`,
      })
    const before = op.op === 'merge' || op.op === 'update' ? (row ? (JSON.parse(row.data) as Fields) : {}) : undefined
    return { path, version: put(db, path, before ? merged(before, op.data) : op.data, viewer.id) }
  }

  const checkRoom = (db: DatabaseSync, before: { documents: number; bytes: number }) => {
    const after = sizeOf(db)
    if (after.documents > MAX_DOCUMENTS && after.documents > before.documents)
      throw full(`This database holds ${MAX_DOCUMENTS} documents, its most: delete some, or keep several items in one.`)
    if (after.bytes > maxBytes && after.bytes > before.bytes)
      throw full(
        `This database is full (${Math.floor(maxBytes / 1024 / 1024)} MiB): delete documents or make them smaller.`,
      )
  }

  const writing = <T>(name: string, work: (db: DatabaseSync) => T) => {
    const db = databaseOf(name)
    copyOnceADay(name, db)
    return atOnce(db, () => {
      const before = sizeOf(db)
      const result = work(db)
      checkRoom(db, before)
      return result
    })
  }

  return {
    get: (name: string, path: string, { viewer, rules }: Reader): Doc | undefined => {
      if (!accessTo(rules, viewer, documentPath(path)).read) return undefined
      const db = reading(name)
      const row = db && rowAt(db, path)
      return row && docOf(row)
    },

    /** The documents of a collection this person may read, filtered and sorted; unsorted, a page at a time by id. */
    query: (
      name: string,
      {
        collection,
        where = [],
        orderBy,
        limit,
        after,
      }: { collection: string; where?: Filter[]; orderBy?: Order; limit: number; after?: string },
      { viewer, rules }: Reader,
    ) => {
      const found = documentsOf(name, collectionPath(collection)).filter(
        (doc) =>
          (after === undefined || doc.id > after) && accessTo(rules, viewer, doc.path).read && matches(doc.data, where),
      )
      const docs = sorted(found, orderBy).slice(0, limit)
      return { docs, next: !orderBy && found.length > limit ? docs.at(-1)!.id : null }
    },

    /** Writes every op or none. `strict` refuses to change a document whose version isn't named. */
    write: (name: string, ops: Op[], reader: Reader, { strict = false } = {}) => {
      const written = writing(name, (db) => ops.map((op) => apply(db, op, reader, strict)))
      changed(
        name,
        written.map((one) => one.path),
      )
      return written
    },

    /**
     * Holds a document for a short time so one person works on it: true for the holder, false while another holds it.
     * It coordinates those who ask; it stops nobody from writing.
     */
    acquire: (name: string, path: string, holder: string, ttlMs: number, { viewer, rules }: Reader) => {
      if (!accessTo(rules, viewer, documentPath(path)).write)
        throw new ProblemError('forbidden', { detail: `${path} can't be held: its rules don't let you write it.` })
      const db = databaseOf(name)
      return atOnce(db, () => {
        const now = Date.now()
        db.prepare('delete from leases where until <= ?').run(now)
        const held = db.prepare('select holder, until from leases where path = ?').get(path) as
          | { holder: string; until: number }
          | undefined
        if (held && held.holder !== holder) return { acquired: false, expiresAt: new Date(held.until).toISOString() }
        const until = now + Math.min(600_000, Math.max(1_000, ttlMs))
        db.prepare('insert into leases values (?, ?, ?) on conflict (path) do update set until = excluded.until').run(
          path,
          holder,
          until,
        )
        return { acquired: true, expiresAt: new Date(until).toISOString() }
      })
    },

    usage: (name: string) => {
      const db = reading(name)
      return {
        ...(db ? sizeOf(db) : { documents: 0, bytes: 0 }),
        maxDocuments: MAX_DOCUMENTS,
        maxBytes,
        collections: (db
          ?.prepare(
            'select collection as name, count(*) as documents from documents group by collection order by collection limit 200',
          )
          .all() ?? []) as { name: string; documents: number }[],
        copies: existsSync(copiesOf(name))
          ? readdirSync(copiesOf(name))
              .map((file) => file.slice(0, 10))
              .sort()
              .reverse()
          : [],
      }
    },

    /** Puts a day’s copy back: everything written since that day’s first change is gone. */
    restore: (name: string, day: string) => {
      const copy = join(copiesOf(name), `${day}.sqlite`)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !existsSync(copy))
        throw new ProblemError('not_found', {
          detail: `There is no copy from ${day}: its info lists the days there are.`,
        })
      const db = databaseOf(name)
      const from = (db.prepare('select version from counter').get() as { version: number }).version
      const paths = (db.prepare('select path from documents').all() as { path: string }[]).map((row) => row.path)
      const coming = `${fileOf(name)}.coming`
      copyFileSync(copy, coming)
      const next = new DatabaseSync(coming)
      // Versions go on from where they were, so a change made from before the restore is still refused
      next.exec(`update counter set version = ${from + 1}; update documents set version = ${from + 1}`)
      const back = (next.prepare('select path from documents').all() as { path: string }[]).map((row) => row.path)
      next.close()
      close(name)
      for (const suffix of ['-wal', '-shm']) rmSync(`${fileOf(name)}${suffix}`, { force: true })
      renameSync(coming, fileOf(name))
      changed(name, [...new Set([...paths, ...back])])
    },

    /** Deletes the database with its copies, for good. */
    remove: (name: string) => {
      close(name)
      for (const suffix of ['', '-wal', '-shm']) rmSync(`${fileOf(name)}${suffix}`, { force: true })
      rmSync(copiesOf(name), { recursive: true, force: true })
      changed(name, [])
      listeners.delete(name)
    },

    /** Hears the paths of every change to a database, until the returned function is called. */
    listen: (name: string, listener: (paths: string[]) => void) => {
      const all = listeners.get(name) ?? new Set()
      listeners.set(name, all.add(listener))
      return () => {
        all.delete(listener)
        if (!all.size && listeners.get(name) === all) listeners.delete(name)
      }
    },
  }
}

export type DataStore = ReturnType<typeof createDataStore>
