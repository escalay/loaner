/* Loaner's page runtime, version 1: loaner.use('db') and loaner.use('user'). Made by `pnpm page-runtime`. */
;(() => {
  'use strict'
  class DataError extends Error {
    code
    constructor(code, message) {
      super(message)
      this.code = code
      this.name = 'DataError'
    }
  }
  const METADATA = Object.freeze({ fromCache: false, hasPendingWrites: false })
  const MOST_READS = 64
  const PART = /^[A-Za-z0-9_.~:@+-]{1,200}$/
  const partsOf = (path, wants) => {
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
    Array.from(crypto.getRandomValues(new Uint8Array(20)), (byte) => 'abcdefghjkmnpqrstuvwxyz23456789'[byte % 31]).join(
      '',
    )
  const frozen = (value) => {
    if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
      Object.freeze(value)
      Object.values(value).forEach(frozen)
    }
    return value
  }
  const snapshotOf = (path, doc) => {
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
  const changesBetween = (before, after) => {
    const was = new Map(before.map((doc, index) => [doc.path, { doc, index }]))
    const is = new Set(after.map((doc) => doc.path))
    return [
      ...before.flatMap((doc, index) =>
        is.has(doc.path) ? [] : [{ type: 'removed', doc, oldIndex: index, newIndex: -1 }],
      ),
      ...after.flatMap((doc, newIndex) => {
        const old = was.get(doc.path)
        if (!old) return [{ type: 'added', doc, oldIndex: -1, newIndex }]
        return old.doc.version === doc.version ? [] : [{ type: 'modified', doc, oldIndex: old.index, newIndex }]
      }),
    ]
  }
  const createData = ({ base, headers = {}, fetch: send = fetch, onEvent }) => {
    const call = async (name, body) => {
      let response
      try {
        response = await send(`${base}/${name}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify(body),
        })
      } catch (error) {
        throw new DataError('unavailable', `The database can't be reached: ${error.message}`)
      }
      const answer = await response.json().catch(() => ({}))
      if (!response.ok)
        throw new DataError(answer.code ?? 'unavailable', answer.message ?? `The database answered ${response.status}`)
      return answer
    }
    const listeners = new Set()
    let waiting = new Set()
    let reading = false
    let retry
    const fail = (listener, problem) => {
      listeners.delete(listener)
      if (listener.fail) listener.fail(problem)
      else console.error(problem)
    }
    const refresh = async () => {
      if (reading) return
      reading = true
      await Promise.resolve()
      while (waiting.size) {
        const batch = [...waiting].filter((one) => listeners.has(one)).slice(0, MOST_READS)
        waiting = new Set([...waiting].filter((one) => listeners.has(one) && !batch.includes(one)))
        if (!batch.length) break
        try {
          const { results } = await call('read', { reads: batch.map((one) => one.read) })
          batch.forEach((listener, index) => listeners.has(listener) && listener.take(results[index]))
        } catch (error) {
          const problem = error
          if (problem.code === 'bad_request' && batch.length > 1) {
            // One of them is wrong: each on its own says which
            for (const listener of batch)
              await call('read', { reads: [listener.read] }).then(
                ({ results }) => listeners.has(listener) && listener.take(results[0]),
                (own) => fail(listener, own),
              )
          } else if (problem.code === 'bad_request') fail(batch[0], problem)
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
    const readAgain = (which) => {
      for (const listener of which) waiting.add(listener)
      void refresh()
    }
    const heard = (event, data) => {
      if (event === 'ready') readAgain(listeners)
      else if (event === 'change') {
        const { paths } = data
        const collections = new Set(paths.map((path) => path.slice(0, path.lastIndexOf('/'))))
        readAgain(
          paths.length
            ? [...listeners].filter(({ read }) =>
                'doc' in read ? paths.includes(read.doc) : collections.has(read.collection),
              )
            : listeners,
        )
      } else onEvent?.(event, data)
    }
    let streaming
    const follow = async (streamed) => {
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
              text = blocks.pop()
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
    const listen = (listener) => {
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
    const write = async (ops) => {
      await call('write', ops)
    }
    const docAt = (path) => {
      partsOf(path, 'document')
      const one =
        (op) =>
        (data, options = {}) =>
          write([{ op, path, data, ...(options.ifVersion === undefined ? {} : { ifVersion: options.ifVersion }) }])
      return {
        id: path.slice(path.lastIndexOf('/') + 1),
        path,
        get: async () => {
          const { results } = await call('read', { reads: [{ doc: path }] })
          return snapshotOf(path, results[0].doc)
        },
        set: one('set'),
        create: (data) => one('create')(data),
        update: one('update'),
        merge: one('merge'),
        delete: (options = {}) =>
          write([{ op: 'delete', path, ...(options.ifVersion === undefined ? {} : { ifVersion: options.ifVersion }) }]),
        acquire: ({ holder, ttlMs }) => call('acquire', { path, holder, ...(ttlMs ? { ttlMs } : {}) }),
        onSnapshot: (next, error) => {
          let last
          return listen({
            read: { doc: path },
            take: (result) => {
              const { doc } = result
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
    const queryOf = (query) => ({
      where: (field, op, value) => queryOf({ ...query, where: [...query.where, { field, op, value }] }),
      orderBy: (field, direction = 'asc') => queryOf({ ...query, orderBy: { field, direction } }),
      limit: (limit) => queryOf({ ...query, limit }),
      get: async () => {
        const { results } = await call('read', { reads: [query] })
        const docs = results[0].docs.map((doc) => snapshotOf(doc.path, doc))
        return {
          docs,
          size: docs.length,
          empty: !docs.length,
          docChanges: () => changesBetween([], docs),
          metadata: METADATA,
        }
      },
      onSnapshot: (next, error) => {
        let last
        return listen({
          read: query,
          take: (result) => {
            const before = last ?? []
            const known = new Map(before.map((doc) => [doc.path, doc]))
            // A document that didn't change is the same object as last time
            const docs = result.docs.map((doc) => {
              const old = known.get(doc.path)
              return old?.version === doc.version ? old : snapshotOf(doc.path, doc)
            })
            if (last && docs.length === last.length && docs.every((doc, index) => doc === last[index])) return
            last = docs
            next({
              docs,
              size: docs.length,
              empty: !docs.length,
              docChanges: () => changesBetween(before, docs),
              metadata: METADATA,
            })
          },
          ...(error ? { fail: error } : {}),
        })
      },
    })
    const collectionAt = (path) => {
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
    const db = { doc: docAt, collection: collectionAt, write }
    return { db: Object.freeze(db), connect, call }
  }
  const BASE = '/_loaner'
  let mine = Number(
    performance.getEntriesByType('navigation')[0]?.serverTiming?.find(({ name }) => name === 'version')?.description ||
      0,
  )
  const RELOADED = 'loaner-reloaded-for'
  const reloadFor = (version) => {
    try {
      if (sessionStorage.getItem(RELOADED) === String(version)) return
      sessionStorage.setItem(RELOADED, String(version))
    } catch {
      return offerReload()
    }
    location.reload()
  }
  let typed = false
  let onVersion
  const offerReload = () => {
    if (document.getElementById('loaner-new-version')) return
    const bar = document.createElement('div')
    bar.id = 'loaner-new-version'
    bar.setAttribute('role', 'status')
    const root = bar.attachShadow({ mode: 'open' })
    root.innerHTML = `<style>
    div{position:fixed;inset:auto 16px 16px;margin:auto;width:fit-content;max-width:calc(100% - 32px);z-index:2147483647;display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;padding:10px 10px 10px 18px;border-radius:8px;background:#14201a;color:#fff;font:500 15px/1.4 system-ui,sans-serif;box-shadow:0 8px 32px rgb(0 0 0/.3)}
    button{min-height:40px;padding:0 14px;border:0;border-radius:6px;background:#fff;color:#14201a;font:inherit;cursor:pointer}
  </style><div>This page was updated.<button>Reload</button></div>`
    root.querySelector('button').addEventListener('click', () => location.reload())
    document.body.append(bar)
  }
  const { db, connect, call } = createData({
    base: BASE,
    onEvent: (event, data) => {
      if (event !== 'version') return
      const { version } = data
      const isNewer = mine > 0 && version > mine
      mine = Math.max(mine, version)
      if (!isNewer) return
      if (onVersion) onVersion(version)
      else if (typed) offerReload()
      else reloadFor(version)
    },
  })
  let asked
  const me = () => (asked ??= call('me', {}).catch((error) => ((asked = undefined), Promise.reject(error))))
  const level = { view: 0, write: 1, admin: 2 }
  const atLeast = async (wanted) => level[(await me()).level] >= level[wanted]
  const user = Object.freeze({
    id: async () => (await me()).id,
    me: async () => ({ ...(await me()) }),
    can: (what) => atLeast(what === 'data.write' ? 'write' : 'admin'),
    canEdit: () => atLeast('admin'),
    isOwner: async () => (await me()).owner,
    profiles: async (ids) => {
      const wanted = [...new Set(ids.filter(Boolean))]
      const { names } = wanted.length ? await call('profiles', { ids: wanted }) : { names: {} }
      return Object.fromEntries(wanted.map((id) => [id, { id, name: names[id] ?? '' }]))
    },
    people: async () => (await call('people', {})).people,
    signOut: async () => {
      await call('leave', {})
      location.reload()
    },
  })
  const PARTS = { db, user }
  Object.defineProperty(window, 'loaner', {
    value: Object.freeze({
      use: async (name) => PARTS[name] ?? null,
      onNewVersion: (listener) => {
        onVersion = listener
      },
    }),
  })
  addEventListener('input', (event) => event.isTrusted && (typed = true), true)
  addEventListener('submit', () => (typed = false))
  connect()
})()
