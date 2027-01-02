/**
 * Serves an artifact at its own host, straight from its files: no machine, no build, and no key, since its URL is
 * what lets a visitor in. The page runs under a policy that lets it load libraries from the listed hosts and talk to
 * nothing but its own host, so a page can't send what it holds elsewhere.
 */
import type { PortHosts } from '../ports/share.js'
import { INDEX, RESERVED_PATH } from './files.js'
import { z } from '@hono/zod-openapi'
import { ProblemError } from '../../kit/index.js'
import { bodyOf, refused, type DataEndpoint } from '../data/endpoint.js'
import type { Rule, Viewer } from '../data/rules.js'
import type { RulesRepo } from '../data/schema.js'
import { RUNTIME, runtimeJs, THEME, themeCss } from './guide.js'
import type { People, Person } from './people.js'
import type { ArtifactFile } from './schema.js'
import type { Artifacts } from './store.js'

/** Google's fonts by the same names, from a service that keeps no record of who loads them. */
export const FONTS = { styles: 'https://api.fonts.coollabs.io', files: 'https://cdn.fonts.coollabs.io' }
export const LIBRARIES = ['https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com', 'https://unpkg.com']

export const CONTENT_POLICY = [
  "default-src 'self' data: blob:",
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: ${LIBRARIES.join(' ')}`,
  `style-src 'self' 'unsafe-inline' ${FONTS.styles} ${LIBRARIES.join(' ')}`,
  `font-src 'self' data: ${FONTS.files} ${LIBRARIES.join(' ')}`,
  "connect-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ')

const HEADERS = {
  'content-security-policy': CONTENT_POLICY,
  'x-content-type-options': 'nosniff',
  // The URL is the secret: never told to the sites a page links to, and never indexed
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
  // Checked at every visit, so a new version shows at the next one
  'cache-control': 'private, no-cache',
}

const answer = (status: number, body: string, more: Record<string, string> = {}) =>
  new Response(`${body}\n`, { status, headers: { ...HEADERS, 'content-type': 'text/plain; charset=utf-8', ...more } })

/** The file a path opens: itself, a folder's index.html, or the page of that name without its `.html`. */
export const fileAt = (files: ArtifactFile[], path: string) => {
  const wanted = path.replace(/^\/+/, '')
  const folder = wanted === '' || wanted.endsWith('/') ? wanted : `${wanted}/`
  return [wanted, `${folder}${INDEX}`, `${wanted}.html`]
    .map((candidate) => files.find((file) => file.path === candidate))
    .find(Boolean)
}

/** What Loaner itself serves on every artifact's host, by path. */
const OWN_FILES = new Map([
  [THEME, { body: themeCss(), type: 'text/css; charset=utf-8' }],
  [RUNTIME, { body: runtimeJs(), type: 'text/javascript; charset=utf-8' }],
])
/** Whether a path opens something: one of the artifact's files, or one of Loaner's own. */
export const opens = (files: ArtifactFile[], path: string) => OWN_FILES.has(path) || Boolean(fileAt(files, path))

/** A path as it was typed, or undefined when it isn't valid. */
const decoded = (path: string) => {
  try {
    return decodeURIComponent(path)
  } catch {
    return undefined
  }
}

/** One of Loaner's own files, on any host: on the API's too, so the theme and the runtime can be read before publishing. */
export const ownFile = (request: Request) => {
  const own = OWN_FILES.get(new URL(request.url).pathname)
  if (!own || (request.method !== 'GET' && request.method !== 'HEAD')) return undefined
  return new Response(request.method === 'HEAD' ? null : own.body, {
    headers: { ...HEADERS, 'content-type': own.type, 'cache-control': 'public, max-age=3600' },
  })
}

/** A tab's icon, for an artifact that brings none: a slip with its torn edge. */
const ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="#2f6b4a" d="M5 2h22v27l-3.7-3-3.6 3-3.7-3-3.7 3-3.6-3L5 29z"/><path stroke="#fff" stroke-width="2.5" d="M10 10h12M10 16h12"/></svg>'

/** Where a personal link leads: it opens the artifact as the person it was made for. */
export const JOIN = `/${RESERVED_PATH}/join/`
const ProfilesSchema = z.object({ ids: z.array(z.string().max(80)).max(200) })

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    headers: { ...HEADERS, 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  })

/** A write must come from the artifact's own page: a page on a sibling host has the same site, but not this origin. */
const fromItsOwnPage = (request: Request, host: string) => {
  const site = request.headers.get('sec-fetch-site')
  if (site) return site === 'same-origin'
  const origin = request.headers.get('origin')
  return origin !== null && URL.canParse(origin) && new URL(origin).host === host
}

/**
 * Answers a request whose host is an artifact's, or undefined for every other. Under /_loaner/ are Loaner's own: the
 * theme, the runtime, personal links, and the calls of `loaner.use`.
 */
export const artifactServer = ({
  artifacts,
  people,
  data,
  rules,
  hosts,
  publicHost,
  addressHeader,
  isOn,
}: {
  artifacts: Artifacts
  people: People
  data: DataEndpoint
  rules: RulesRepo
  hosts: PortHosts
  publicHost?: string
  addressHeader?: string
  isOn: () => Promise<boolean>
}) => {
  // Sent over https only, and for this host alone, wherever the server has a public one
  const secure = Boolean(publicHost) && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(publicHost!)
  const cookie = secure ? '__Host-loaner' : 'loaner'
  const cookieLine = (token: string, seconds: number) =>
    `${cookie}=${token}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
  const tokenIn = (request: Request) =>
    new RegExp(`(?:^|;\\s*)${cookie}=([a-z0-9]+)`).exec(request.headers.get('cookie') ?? '')?.[1]
  const personIn = (artifact: string, request: Request) => {
    const token = tokenIn(request)
    return token ? people.byToken(artifact, token) : Promise.resolve(undefined)
  }
  const viewerOf = (person?: Person): Viewer =>
    person ? { id: person.id, level: person.level } : { id: null, level: 'view' }

  const join = async (artifact: string, token: string) => {
    if (!(await people.byToken(artifact, token)))
      return answer(404, 'This link doesn’t work any more. Ask whoever sent it for a new one.')
    return new Response(null, {
      status: 303,
      headers: {
        ...HEADERS,
        'cache-control': 'no-store',
        location: '/',
        'set-cookie': cookieLine(token, 400 * 86_400),
      },
    })
  }

  /** The calls a page's script makes. */
  const call = async (
    artifact: string,
    name: string,
    request: Request,
    host: string,
  ): Promise<Response | undefined> => {
    // Reading is for whoever has the URL, an app's server too; a page elsewhere can't see the answer (no CORS)
    if (request.method === 'POST' && name !== 'read' && !fromItsOwnPage(request, host))
      throw new ProblemError('forbidden', {
        detail:
          'Only the artifact’s own page writes this way. Elsewhere, write with a key: POST /api/v1/data/{name}/write at Loaner’s own address.',
      })
    if (request.method === 'POST') {
      const person = await personIn(artifact, request)
      if (name === 'me') return json({ ...viewerOf(person), name: person?.name ?? '', owner: person?.owner ?? false })
      if (name === 'leave') return json({}, { 'set-cookie': cookieLine('', 0) })
      if (name === 'profiles') {
        // Names are for the people of the artifact, not for everyone with its URL
        const { ids } = await bodyOf(request, ProfilesSchema)
        const known = person ? await people.names(artifact, ids) : []
        return json({ names: Object.fromEntries(known.map((one) => [one.id, one.name])) })
      }
      if (name === 'people') {
        if (person) await people.owner(artifact)
        return json({
          people: person ? (await people.list(artifact)).map(({ id, name: called }) => ({ id, name: called })) : [],
        })
      }
    }
    const from = addressHeader ? request.headers.get(addressHeader) : null
    return data(request, name, {
      name: artifact,
      ...(from ? { from } : {}),
      // Asked each time: someone taken off, or a rule changed, counts from the next call or event on
      readerOf: async (): Promise<{ viewer: Viewer; rules: Rule[] }> => ({
        viewer: viewerOf(await personIn(artifact, request)),
        rules: await rules.get(artifact),
      }),
      also: (send) => {
        const stop = artifacts.listen(artifact, (version) => send('version', { version }))
        // The live one first, for a page that was asleep or offline when it was published
        void artifacts.get(artifact).then((row) => row && send('version', { version: row.version }))
        return stop
      },
    })
  }

  /** Whether this is someone of the artifact, or someone opening a link that makes them one. */
  const isKnown = async (artifact: string, request: Request) => {
    const { pathname } = new URL(request.url)
    const token = pathname.startsWith(JOIN) ? pathname.slice(JOIN.length) : tokenIn(request)
    return token !== undefined && (await people.byToken(artifact, token)) !== undefined
  }

  const serve = async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url)
    const host = (request.headers.get('host') ?? url.host).toLowerCase()
    const name = hosts.slugOf(host) ?? (publicHost ? hosts.slugOf(host, publicHost) : undefined)
    const row = name ? await artifacts.get(name) : undefined
    if (!row || !(await isOn())) return undefined
    const path = decoded(url.pathname)
    const reading = request.method === 'GET' || request.method === 'HEAD'
    const own = ownFile(request)
    if (own) return own
    if (path?.startsWith(JOIN) && request.method === 'GET') return join(row.name, path.slice(JOIN.length))
    if (path?.startsWith(`/${RESERVED_PATH}/`))
      try {
        const answered = await call(row.name, path.slice(RESERVED_PATH.length + 2), request, host)
        return answered ?? answer(404, 'Nothing is here.')
      } catch (error) {
        return refused(error)
      }
    if (!reading) return answer(405, 'An artifact is read with GET.', { allow: 'GET, HEAD' })
    const file = path === undefined ? undefined : fileAt(await artifacts.filesOf(row.name, row.version), path)
    // Every browser asks for one; without an answer each page logs an error
    if (!file && path === '/favicon.ico')
      return new Response(ICON, { headers: { ...HEADERS, 'content-type': 'image/svg+xml' } })
    if (!file) return answer(404, 'This artifact has no such file.')
    const isPage = file.type.startsWith('text/html')
    const etag = isPage ? `"${file.sha256}-${row.version}"` : `"${file.sha256}"`
    const headers = {
      ...HEADERS,
      'content-type': file.type,
      etag,
      // How a page knows which version it is, to tell a newer one apart (runtime/page.ts)
      ...(isPage ? { 'server-timing': `version;desc="${row.version}"` } : {}),
    }
    if (request.headers.get('if-none-match')?.includes(etag)) return new Response(null, { status: 304, headers })
    const sized = { ...headers, 'content-length': String(file.bytes) }
    if (request.method === 'HEAD') return new Response(null, { headers: sized })
    return new Response(new Uint8Array(await artifacts.read(file)), { headers: sized })
  }

  return { serve, isKnown }
}
