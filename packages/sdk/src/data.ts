/**
 * The client for a Loaner database: documents in collections, read once or followed live. The same code runs in a
 * page (`loaner.use('db')`, served as /_loaner/loaner-1.js) and in a deployed app's server (`dataClient()`).
 *
 * @example
 * import { dataClient } from 'loaner-sdk/data'
 * const db = dataClient() // LOANER_DATA_URL and LOANER_DATA_TOKEN, set by a deploy with data: true
 * await db.doc('tasks/t1').set({ title: 'Call the bank', done: false })
 * const open = await db.collection('tasks').where('done', '==', false).get()
 */
export type Fields = Record<string, unknown>
export type Operator = '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in' | 'not-in' | 'array-contains'

export interface DocumentSnapshot {
  id: string
  path: string
  /** False when it isn't there, or you may not read it. */
  exists: boolean
  /** Goes up with every change: pass it as `ifVersion` to change only what you read. */
  version: number | null
    updatedAt: string | null
  /** The id of whoever made it. */
  by: string | null
  /** Its fields, frozen: copy before you change them. */
  data: () => Fields | undefined
  metadata: { fromCache: boolean; hasPendingWrites: boolean }
}
export interface DocumentChange {
  type: 'added' | 'modified' | 'removed'
  doc: DocumentSnapshot
  oldIndex: number
  newIndex: number
}
export interface QuerySnapshot {
  docs: DocumentSnapshot[]
  size: number
  empty: boolean
  /** What changed since this listener's last snapshot. */
  docChanges: () => DocumentChange[]
  metadata: { fromCache: boolean; hasPendingWrites: boolean }
}
export interface WriteOptions {
  /** Write only if the document is still at this version (0: not there). */
  ifVersion?: number
}
export interface Lease {
  acquired: boolean
  expiresAt: string
}
type Stop = () => void

export interface DocumentReference {
  id: string
  path: string
  get: () => Promise<DocumentSnapshot>
  /** Writes the whole document. */
  set: (data: Fields, options?: WriteOptions) => Promise<void>
  /** Writes it only if nothing is there; else fails with the code `already_exists`. */
  create: (data: Fields) => Promise<void>
  /** Changes some fields of a document that exists. */
  update: (data: Fields, options?: WriteOptions) => Promise<void>
  /** Changes some fields, making the document if needed. */
  merge: (data: Fields, options?: WriteOptions) => Promise<void>
  delete: (options?: WriteOptions) => Promise<void>
  /** Holds it for a short time, so that one of those who ask works on it. */
  acquire: (options: { holder: string; ttlMs?: number }) => Promise<Lease>
  onSnapshot: (next: (snapshot: DocumentSnapshot) => void, error?: (problem: DataError) => void) => Stop
  collection: (path: string) => CollectionReference
}
export interface Query {
  where: (field: string, op: Operator, value: unknown) => Query
  orderBy: (field: string, direction?: 'asc' | 'desc') => Query
  limit: (count: number) => Query
  get: () => Promise<QuerySnapshot>
  onSnapshot: (next: (snapshot: QuerySnapshot) => void, error?: (problem: DataError) => void) => Stop
}
export interface CollectionReference extends Query {
  path: string
  /** A document in it; with no id, one with a new random id. */
  doc: (id?: string) => DocumentReference
  /** Writes a new document under a random id. */
  add: (data: Fields) => Promise<DocumentReference>
}
export type WriteOp =
  | { op: 'set' | 'create' | 'merge' | 'update'; path: string; data: Fields; ifVersion?: number }
  | { op: 'delete'; path: string; ifVersion?: number }
export interface Database {
  doc: (path: string) => DocumentReference
  collection: (path: string) => CollectionReference
  /** Writes up to 50 changes, all or none. */
  write: (ops: WriteOp[]) => Promise<void>
}

/** A call that was refused. `code` is stable: `conflict`, `already_exists`, `forbidden`, `quota_exceeded`, `unavailable`… */
export class DataError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'DataError'
  }
}

interface WireDoc {
  id: string
  path: string
  data: Fields
    version: number
  updatedAt: string
  by: string | null
}
interface WireQuery {
  collection: string
  where: { field: string; op: Operator; value: unknown }[]
  orderBy?: { field: string; direction: 'asc' | 'desc' }
  limit: number
}
type Read = { doc: string } | WireQuery
type Result = { doc: WireDoc | null } | { docs: WireDoc[]; next: string | null }

export interface DataTransport {
  base: string
  headers?: Record<string, string>
  fetch?: typeof fetch
  /** Hears the stream's own events besides `change` (a page's `version`). */
  onEvent?: (event: string, data: unknown) => void
}

const METADATA = Object.freeze({ fromCache: false, hasPendingWrites: false })
const MOST_READS = 64
const PART = /^[A-Za-z0-9_.~:@+-]{1,200}$/

const partsOf = (path: string, wants: 'document' | 'collection') => {
  const parts = String(path).split('/')
  const even = parts.length % 2 === 0
  if (parts.some((part) => !PART.test(part) || part === '.' || part === '..'))
    throw new TypeError(`"${path}" isn't a path: use letters, digits and _ - . ~ : @ + between slashes`)
  if (even !== (wants === 'document'))
    throw new TypeError(
      `"${path}" has ${parts.length} ${parts.length === 1 ? 'part' : 'parts'}: a ${wants} needs an ${wants === 'document' ? 'even number, like tasks/t1' : 'odd number, like tasks'}`,
    )
  return parts
}
const randomId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(20)), (byte) => 'abcdefghjkmnpqrstuvwxyz23456789'[byte % 31]).join('')

const frozen = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    Object.values(value).forEach(frozen)
  }
  return value
}
const snapshotOf = (path: string, doc: WireDoc | null): DocumentSnapshot => {
  const data = doc ? frozen(doc.data) : undefined
  return Object.freeze({
    id: path.slice(path.lastIndexOf('/') + 1),
    path,
    exists: doc !== null,
    version: doc?.version ?? null,
        updatedAt: doc?.updatedAt ?? null,
    by: doc?.by ?? null,
    data: () => data,
    metadata: METADATA,
  })
}

const changesBetween = (before: DocumentSnapshot[], after: DocumentSnapshot[]): DocumentChange[] => {
  const was = new Map(before.map((doc, index) => [doc.path, { doc, index }]))
  const is = new Set(after.map((doc) => doc.path))
  return [
    ...before.flatMap((doc, index): DocumentChange[] =>
      is.has(doc.path) ? [] : [{ type: 'removed', doc, oldIndex: index, newIndex: -1 }],
    ),
    ...after.flatMap((doc, newIndex): DocumentChange[] => {
      const old = was.get(doc.path)
      if (!old) return [{ type: 'added', doc, oldIndex: -1, newIndex }]
      return old.doc.version === doc.version ? [] : [{ type: 'modified', doc, oldIndex: old.index, newIndex }]
    }),
  ]
}

interface Listener {
  read: Read
  /** Takes each answer; says nothing when nothing changed. */
  take: (result: Result) => void
  fail?: (problem: DataError) => void
}

/** A database over the calls at `base`: what a page and a server both use. */
export const createData = ({ base, headers = {}, fetch: send = fetch, onEvent }: DataTransport) => {
  const call = async <T>(name: string, body: unknown): Promise<T> => {
    let response: Response
    try {
      response = await send(`${base}/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      })
    } catch (error) {
      throw new DataError('unavailable', `The database can't be reached: ${(error as Error).message}`)
    }
    const answer = (await response.json().catch(() => ({}))) as T & { code?: string; message?: string }
    if (!response.ok)
      throw new DataError(answer.code ?? 'unavailable', answer.message ?? `The database answered ${response.status}`)
    return answer
  }

  const listeners = new Set<Listener>()
  let waiting = new Set<Listener>()
  let reading = false
  let retry: ReturnType<typeof setTimeout> | undefined

  const fail = (listener: Listener, problem: DataError) => {
    listeners.delete(listener)
    if (listener.fail) listener.fail(problem)
    else console.error(problem)
  }

  /** Reads what every waiting listener asked for, in as few calls as fit; what changes meanwhile is read after. */
  const refresh = async () => {
    if (reading) return
    reading = true
    await Promise.resolve()
    while (waiting.size) {
      const batch = [...waiting].filter((one) => listeners.has(one)).slice(0, MOST_READS)
      waiting = new Set([...waiting].filter((one) => listeners.has(one) && !batch.includes(one)))
      if (!batch.length) break
      try {
        const { results } = await call<{ results: Result[] }>('read', { reads: batch.map((one) => one.read) })
        batch.forEach((listener, index) => listeners.has(listener) && listener.take(results[index]!))
      } catch (error) {
        const problem = error as DataError
        if (problem.code === 'bad_request' && batch.length > 1) {
          // One of them is wrong: each on its own says which
          for (const listener of batch)
            await call<{ results: Result[] }>('read', { reads: [listener.read] }).then(
              ({ results }) => listeners.has(listener) && listener.take(results[0]!),
              (own: DataError) => fail(listener, own),
            )
        } else if (problem.code === 'bad_request') fail(batch[0]!, problem)
        else {
          for (const listener of batch) waiting.add(listener)
          clearTimeout(retry)
          retry = setTimeout(() => void refresh(), 2_000 + Math.random() * 2_000)
          break
        }
      }
    }
    reading = false
  }
  const readAgain = (which: Iterable<Listener>) => {
    for (const listener of which) waiting.add(listener)
    void refresh()
  }

  const heard = (event: string, data: unknown) => {
    if (event === 'ready') readAgain(listeners)
    else if (event === 'change') {
      const { paths } = data as { paths: string[] }
      const collections = new Set(paths.map((path) => path.slice(0, path.lastIndexOf('/'))))
      readAgain(
        paths.length
          ? [...listeners].filter(({ read }) => ('doc' in read ? paths.includes(read.doc) : collections.has(read.collection)))
          : listeners,
      )
    } else onEvent?.(event, data)
  }

  let streaming: AbortController | undefined
  /** Follows the stream of changes for as long as someone listens, and comes back after a break. */
  const follow = async (streamed: AbortController) => {
    for (let pause = 500; !streamed.signal.aborted; pause = Math.min(pause * 2, 30_000)) {
      try {
        const response = await send(`${base}/live`, { headers, signal: streamed.signal })
        if (response.ok && response.body) {
          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let text = ''
          for (let part = await reader.read(); !part.done; part = await reader.read()) {
            pause = 500
            text += decoder.decode(part.value, { stream: true })
            const blocks = text.split('\n\n')
            text = blocks.pop()!
            for (const block of blocks) {
              const event = /^event: (.*)$/m.exec(block)?.[1]
              const data = /^data: (.*)$/m.exec(block)?.[1]
              if (event && data) heard(event, JSON.parse(data))
            }
          }
        }
      } catch {
        // Offline or ended: asked again below
      }
      if (!streamed.signal.aborted) await new Promise((resolve) => setTimeout(resolve, pause * (0.5 + Math.random())))
    }
  }
  const connect = () => {
    if (streaming) return
    streaming = new AbortController()
    void follow(streaming)
  }
  const listen = (listener: Listener): Stop => {
    listeners.add(listener)
    connect()
    readAgain([listener])
    return () => {
      listeners.delete(listener)
      if (!listeners.size && !onEvent) {
        streaming?.abort()
        streaming = undefined
      }
    }
  }

  const write = async (ops: WriteOp[]) => {
    await call('write', ops)
  }

  const docAt = (path: string): DocumentReference => {
    partsOf(path, 'document')
    const one = (op: 'set' | 'create' | 'merge' | 'update') => (data: Fields, options: WriteOptions = {}) =>
      write([{ op, path, data, ...(options.ifVersion === undefined ? {} : { ifVersion: options.ifVersion }) }])
    return {
      id: path.slice(path.lastIndexOf('/') + 1),
      path,
      get: async () => {
        const { results } = await call<{ results: [{ doc: WireDoc | null }] }>('read', { reads: [{ doc: path }] })
        return snapshotOf(path, results[0].doc)
      },
      set: one('set'),
      create: (data) => one('create')(data),
      update: one('update'),
      merge: one('merge'),
      delete: (options = {}) =>
        write([{ op: 'delete', path, ...(options.ifVersion === undefined ? {} : { ifVersion: options.ifVersion }) }]),
      acquire: ({ holder, ttlMs }) => call<Lease>('acquire', { path, holder, ...(ttlMs ? { ttlMs } : {}) }),
      onSnapshot: (next, error) => {
        let last: number | null | undefined
        return listen({
          read: { doc: path },
          take: (result) => {
            const { doc } = result as { doc: WireDoc | null }
            if (last === (doc?.version ?? null)) return
            last = doc?.version ?? null
            next(snapshotOf(path, doc))
          },
          ...(error ? { fail: error } : {}),
        })
      },
      collection: (under) => collectionAt(`${path}/${under}`),
    }
  }

  const queryOf = (query: WireQuery): Query => ({
    where: (field, op, value) => queryOf({ ...query, where: [...query.where, { field, op, value }] }),
    orderBy: (field, direction = 'asc') => queryOf({ ...query, orderBy: { field, direction } }),
    limit: (limit) => queryOf({ ...query, limit }),
    get: async () => {
      const { results } = await call<{ results: [{ docs: WireDoc[] }] }>('read', { reads: [query] })
      const docs = results[0].docs.map((doc) => snapshotOf(doc.path, doc))
      return { docs, size: docs.length, empty: !docs.length, docChanges: () => changesBetween([], docs), metadata: METADATA }
    },
    onSnapshot: (next, error) => {
      let last: DocumentSnapshot[] | undefined
      return listen({
        read: query,
        take: (result) => {
          const before = last ?? []
          const known = new Map(before.map((doc) => [doc.path, doc]))
          // A document that didn't change is the same object as last time
          const docs = (result as { docs: WireDoc[] }).docs.map((doc) => {
            const old = known.get(doc.path)
            return old?.version === doc.version ? old : snapshotOf(doc.path, doc)
          })
          if (last && docs.length === last.length && docs.every((doc, index) => doc === last![index])) return
          last = docs
          next({ docs, size: docs.length, empty: !docs.length, docChanges: () => changesBetween(before, docs), metadata: METADATA })
        },
        ...(error ? { fail: error } : {}),
      })
    },
  })
  const collectionAt = (path: string): CollectionReference => {
    partsOf(path, 'collection')
    return {
      ...queryOf({ collection: path, where: [], limit: 1_000 }),
      path,
      doc: (id = randomId()) => docAt(`${path}/${id}`),
      add: async (data) => {
        const made = docAt(`${path}/${randomId()}`)
        await made.create(data)
        return made
      },
    }
  }

  const db: Database = { doc: docAt, collection: collectionAt, write }
  return { db: Object.freeze(db), connect, call }
}

/**
 * A database from a server. In an app deployed with `data: true`: its own, with no arguments. With `url`, an artifact's
 * (`<its address>/_loaner`): what anyone with that address may read. A locked one needs its `password`.
 */
export const dataClient = ({
  url = process.env.LOANER_DATA_URL,
  token = url === process.env.LOANER_DATA_URL ? process.env.LOANER_DATA_TOKEN : undefined,
  password,
}: { url?: string; token?: string; password?: string } = {}): Database => {
  if (!url)
    throw new Error('No database here: deploy with data: true, which sets LOANER_DATA_URL and LOANER_DATA_TOKEN')
  return createData({
    base: url.replace(/\/$/, ''),
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(password ? { 'x-loaner-password': password } : {}),
    },
  }).db
}
