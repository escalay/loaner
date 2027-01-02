/**
 * A password on anything Loaner serves at a URL of its own: an artifact, a deployment, a shared port. Whoever opens it
 * gets a page that asks for the password, and then the thing itself for a month on that browser. Checked before the
 * artifact or the machine hears of the request, so an app needs no change. Changing the password asks everyone again.
 */
import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { eq } from 'drizzle-orm'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { randomLetters, type Db } from '../../kit/index.js'
import type { PortHosts } from '../ports/share.js'
import { unlockPage } from './page.js'

const locks = sqliteTable('url_locks', {
  name: text('name').primaryKey(),
  salt: text('salt').notNull(),
  /** scrypt of the password; also what its visitors' passes are signed with, so a new password ends them. */
  hash: text('hash').notNull(),
  createdAt: text('created_at').notNull(),
})
export const LOCKS_MIGRATIONS = [
  'create table if not exists url_locks (name text primary key, salt text not null, hash text not null, created_at text not null)',
] as const

type Lock = typeof locks.$inferSelect

export const UNLOCK = '/_loaner/unlock'
/** Lets Loaner's own browser into what it was asked to look at: one visit, within a minute. */
export const PASS = '/_loaner/pass/'
/** How a script opens a locked URL, where there is no page to type in. */
export const PASSWORD_HEADER = 'x-loaner-password'
const PASS_SECONDS = 30 * 86_400
const MAX_WRONG = 10
const WRONG_WINDOW_MS = 10 * 60_000
/** Checking a password is slow on purpose, so only a few are checked at once. */
const MAX_CHECKS = 4

const derive = async (password: string, salt: string) =>
  ((await promisify(scrypt)(password.normalize('NFC'), Buffer.from(salt, 'hex'), 32)) as Buffer).toString('hex')
const same = (a: string, b: string) => {
  const [left, right] = [Buffer.from(a), Buffer.from(b)]
  return left.length === right.length && timingSafeEqual(left, right)
}

/** A password that is easy to read out: three groups of four letters and digits. */
export const easyPassword = () => [4, 4, 4].map(randomLetters).join('-').toLowerCase()

export const createLocks = (db: Db) => {
  const passes = new Map<string, { name: string; until: number }>()
  const get = async (name: string) => (await db.select().from(locks).where(eq(locks.name, name)))[0]
  return {
    get,
    names: async () => new Set((await db.select({ name: locks.name }).from(locks)).map((row) => row.name)),
    set: async (name: string, password: string) => {
      const salt = randomBytes(16).toString('hex')
      const row: Lock = { name, salt, hash: await derive(password, salt), createdAt: new Date().toISOString() }
      await db.insert(locks).values(row).onConflictDoUpdate({ target: locks.name, set: row })
    },
    /** A token that opens this lock once. */
    pass: async (name: string) => {
      for (const [token, one] of passes) if (one.until < Date.now()) passes.delete(token)
      const token = randomLetters(40).toLowerCase()
      passes.set(token, { name, until: Date.now() + 60_000 })
      return token
    },
    usePass: (name: string, token: string) => {
      const one = passes.get(token)
      passes.delete(token)
      return one?.name === name && one.until > Date.now()
    },
    remove: (name: string) => db.delete(locks).where(eq(locks.name, name)),
  }
}
export type Locks = ReturnType<typeof createLocks>

const signed = (lock: Lock, until: number) =>
  createHmac('sha256', lock.hash).update(`${lock.name} ${until}`).digest('hex')
const passFor = (lock: Lock, seconds: number) => {
  const until = Math.floor(Date.now() / 1000) + seconds
  return `${until}.${signed(lock, until)}`
}
const isPass = (lock: Lock, pass: string | undefined) => {
  const [, until, signature] = /^(\d{10})\.([a-f0-9]{64})$/.exec(pass ?? '') ?? []
  return Boolean(until && Number(until) > Date.now() / 1000 && same(signature!, signed(lock, Number(until))))
}

/** Where to go once it is open: a path of the same host, never another site. */
const safePath = (path: string) => (/^\/(?![/\\])/.test(path) && !path.startsWith(UNLOCK) ? path : '/')

const COOKIE = /(?:^|;\s*)(?:__Host-)?loaner-pass=([^;]*)/
/** The request's cookies without Loaner's own, for an app that has no business with them. */
export const withoutPass = (cookies: string) =>
  cookies
    .split(/;\s*/)
    .filter((one) => !/^(__Host-)?loaner-pass=/.test(one))
    .join('; ')

/**
 * Answers a request to a locked URL that hasn't given the password; undefined lets it through. `isKnown` says whether
 * someone is let in another way: a person of an artifact came with a link of their own.
 */
export const lockGate = ({
  locks: store,
  hosts,
  publicHost,
  addressHeader,
  titleOf,
  isKnown,
}: {
  locks: Locks
  hosts: PortHosts
  publicHost?: string
  addressHeader?: string
  titleOf: (name: string) => Promise<string | undefined>
  isKnown: (name: string, request: Request) => Promise<boolean>
}) => {
  const secure = Boolean(publicHost) && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(publicHost!)
  const wrong = new Map<string, { count: number; since: number }>()
  /** Passwords found right lately, so a script that sends one with every request isn't slowed each time. */
  const right = new Map<string, { password: string; until: number }>()
  let checking = 0

  const check = async (lock: Lock, password: string, from: string): Promise<'open' | 'wrong' | 'wait'> => {
    const known = right.get(lock.hash)
    if (known && known.until > Date.now() && same(known.password, password)) return 'open'
    const who = `${lock.name} ${from}`
    const tries = wrong.get(who)
    const recent = tries && Date.now() - tries.since < WRONG_WINDOW_MS ? tries : { count: 0, since: Date.now() }
    if (recent.count >= MAX_WRONG || checking >= MAX_CHECKS) return 'wait'
    checking++
    try {
      if (same(await derive(password, lock.salt), lock.hash)) {
        wrong.delete(who)
        right.set(lock.hash, { password, until: Date.now() + WRONG_WINDOW_MS })
        if (right.size > 1_000) right.delete(right.keys().next().value!)
        return 'open'
      }
    } finally {
      checking--
    }
    wrong.delete(who)
    wrong.set(who, { ...recent, count: recent.count + 1 })
    if (wrong.size > 10_000) wrong.delete(wrong.keys().next().value!)
    return 'wrong'
  }

  return async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url)
    const host = (request.headers.get('host') ?? url.host).toLowerCase()
    const name = hosts.slugOf(host) ?? (publicHost ? hosts.slugOf(host, publicHost) : undefined)
    const lock = name ? await store.get(name) : undefined
    if (!lock) return undefined
    if (isPass(lock, COOKIE.exec(request.headers.get('cookie') ?? '')?.[1]) && url.pathname !== UNLOCK) return undefined
    if (await isKnown(lock.name, request)) return undefined
    const letIn = (next: string, seconds = PASS_SECONDS) =>
      new Response(null, {
        status: 303,
        headers: {
          location: next,
          'cache-control': 'no-store',
          'set-cookie': `${secure ? '__Host-' : ''}loaner-pass=${passFor(lock, seconds)}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`,
        },
      })
    if (url.pathname.startsWith(PASS) && store.usePass(lock.name, url.pathname.slice(PASS.length)))
      return letIn(safePath(url.searchParams.get('next') ?? '/'), 300)

    const from = (addressHeader && request.headers.get(addressHeader)) || ''
    const wantsPage = (request.headers.get('accept') ?? '').includes('text/html')
    const refuse = async (status: 401 | 429, next: string, note?: string) => {
      const headers = {
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex, nofollow',
        'referrer-policy': 'same-origin',
        'x-content-type-options': 'nosniff',
        ...(status === 429 ? { 'retry-after': '600' } : {}),
      }
      if (!wantsPage)
        return new Response(
          JSON.stringify({
            code: 'locked',
            message:
              note ?? `This URL has a password: send it in the ${PASSWORD_HEADER} header, or open it in a browser.`,
          }),
          { status, headers: { ...headers, 'content-type': 'application/json' } },
        )
      return new Response(unlockPage({ title: await titleOf(lock.name), next, ...(note ? { note } : {}) }), {
        status,
        headers: {
          ...headers,
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy':
            "default-src 'none'; style-src 'unsafe-inline' https://api.fonts.coollabs.io; font-src https://cdn.fonts.coollabs.io; form-action 'self'; base-uri 'none'; frame-ancestors 'self'",
        },
      })
    }
    const SLOW = 'Too many tries. Wait ten minutes, then try again.'

    if (url.pathname === UNLOCK && request.method === 'POST') {
      const form = new URLSearchParams((await request.text()).slice(0, 4_096))
      const next = safePath(form.get('next') ?? '/')
      const found = await check(lock, form.get('password') ?? '', from)
      if (found !== 'open')
        return refuse(
          found === 'wait' ? 429 : 401,
          next,
          found === 'wait' ? SLOW : 'That isn’t the password. Try again.',
        )
      return letIn(next)
    }
    const password = request.headers.get(PASSWORD_HEADER)
    if (password) {
      const found = await check(lock, password, from)
      if (found === 'open') return undefined
      return refuse(found === 'wait' ? 429 : 401, '/', found === 'wait' ? SLOW : 'That isn’t the password.')
    }
    return refuse(401, url.pathname === UNLOCK ? '/' : `${url.pathname}${url.search}`)
  }
}
