/**
 * What a page gets from `<script src="/_loaner/loaner-1.js"></script>`: `loaner.use('db')` and `loaner.use('user')`,
 * and a page that moves to a new version by itself, unless someone is in the middle of typing. Written here, served
 * as plain JavaScript: `pnpm page-runtime` makes loaner-1.js from this file and the SDK's data.ts.
 */
import { createData } from '../../../../../../packages/sdk/src/data.js'

interface Me {
  id: string | null
  name: string
  level: 'view' | 'write' | 'admin'
  owner: boolean
}

const BASE = '/_loaner'
/** The version this page is: said with the page itself, else the first one heard. */
let mine = Number(
  (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.serverTiming?.find(
    ({ name }) => name === 'version',
  )?.description || 0,
)
const RELOADED = 'loaner-reloaded-for'
/** Loads the new version, once: a page that comes back no newer must not go round and round. */
const reloadFor = (version: number) => {
  try {
    if (sessionStorage.getItem(RELOADED) === String(version)) return
    sessionStorage.setItem(RELOADED, String(version))
  } catch {
    return offerReload()
  }
  location.reload()
}
let typed = false
let onVersion: ((version: number) => void) | undefined

/** Says a new version is there, for someone whose typing a reload would lose. */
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
  root.querySelector('button')!.addEventListener('click', () => location.reload())
  document.body.append(bar)
}

const { db, connect, call } = createData({
  base: BASE,
  onEvent: (event, data) => {
    if (event !== 'version') return
    const { version } = data as { version: number }
    const isNewer = mine > 0 && version > mine
    mine = Math.max(mine, version)
    if (!isNewer) return
    if (onVersion) onVersion(version)
    else if (typed) offerReload()
    else reloadFor(version)
  },
})

let asked: Promise<Me> | undefined
const me = () => (asked ??= call<Me>('me', {}).catch((error) => ((asked = undefined), Promise.reject(error))))
const level = { view: 0, write: 1, admin: 2 }
const atLeast = async (wanted: keyof typeof level) => level[(await me()).level] >= level[wanted]

const user = Object.freeze({
  /** Who is looking, by an id that stays theirs on this artifact; null for someone who only has the URL. */
  id: async () => (await me()).id,
  me: async () => ({ ...(await me()) }),
  /** `data.write`: whether they were invited, so may write shared data unless its rules ask for more. */
  can: (what: string) => atLeast(what === 'data.write' ? 'write' : 'admin'),
  canEdit: () => atLeast('admin'),
  isOwner: async () => (await me()).owner,
  /** Names for the ids found in data: store ids, ask for names when you draw. */
  profiles: async (ids: string[]) => {
    const wanted = [...new Set(ids.filter(Boolean))]
    const { names } = wanted.length
      ? await call<{ names: Record<string, string> }>('profiles', { ids: wanted })
      : { names: {} as Record<string, string> }
    return Object.fromEntries(wanted.map((id) => [id, { id, name: names[id] ?? '' }]))
  },
  /** Everyone invited, by name, for picking someone; nobody for a visitor who wasn't. */
  people: async () => (await call<{ people: { id: string; name: string }[] }>('people', {})).people,
  signOut: async () => {
    await call('leave', {})
    location.reload()
  },
})

const PARTS: Record<string, unknown> = { db, user }

Object.defineProperty(window, 'loaner', {
  value: Object.freeze({
    /** The part by this name, or null when Loaner has none: write the page so that it works without. */
    use: async (name: string) => PARTS[name] ?? null,
    /** Hears about a new version in place of the reload. */
    onNewVersion: (listener: (version: number) => void) => {
      onVersion = listener
    },
  }),
})
addEventListener('input', (event) => event.isTrusted && (typed = true), true)
addEventListener('submit', () => (typed = false))
connect()
