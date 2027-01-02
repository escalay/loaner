/**
 * Serves an artifact at its own host, straight from its files: no machine, no build, and no key, since its URL is
 * what lets a visitor in. The page runs under a policy that lets it load libraries from the listed hosts and talk to
 * nothing but its own host, so a page can't send what it holds elsewhere.
 */
import type { PortHosts } from '../ports/share.js'
import { INDEX, RESERVED_PATH } from './files.js'
import { THEME, themeCss } from './guide.js'
import type { ArtifactFile } from './schema.js'
import type { Artifacts } from './store.js'

const LIBRARIES = ['https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com', 'https://unpkg.com']

export const CONTENT_POLICY = [
  "default-src 'self' data: blob:",
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: ${LIBRARIES.join(' ')}`,
  `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com ${LIBRARIES.join(' ')}`,
  `font-src 'self' data: https://fonts.gstatic.com ${LIBRARIES.join(' ')}`,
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
const OWN_FILES = new Map([[THEME, themeCss()]])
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

/** Answers a request whose host is an artifact's, or undefined for every other. */
export const artifactServer =
  ({
    artifacts,
    hosts,
    publicHost,
    isOn,
  }: {
    artifacts: Artifacts
    hosts: PortHosts
    publicHost?: string
    isOn: () => Promise<boolean>
  }) =>
  async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url)
    const host = (request.headers.get('host') ?? url.host).toLowerCase()
    const name = hosts.slugOf(host) ?? (publicHost ? hosts.slugOf(host, publicHost) : undefined)
    const row = name ? await artifacts.get(name) : undefined
    if (!row || !(await isOn())) return undefined
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return answer(405, 'An artifact is read with GET.', { allow: 'GET, HEAD' })
    const path = decoded(url.pathname)
    const own = path === undefined ? undefined : OWN_FILES.get(path)
    if (own !== undefined)
      return new Response(request.method === 'HEAD' ? null : own, {
        headers: { ...HEADERS, 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=3600' },
      })
    if (path === undefined || path.startsWith(`/${RESERVED_PATH}/`)) return answer(404, 'Nothing is here.')
    const file = fileAt(await artifacts.filesOf(row.name, row.version), path)
    if (!file) return answer(404, 'This artifact has no such file.')
    const etag = `"${file.sha256}"`
    const headers = { ...HEADERS, 'content-type': file.type, etag }
    if (request.headers.get('if-none-match')?.includes(etag)) return new Response(null, { status: 304, headers })
    const sized = { ...headers, 'content-length': String(file.bytes) }
    if (request.method === 'HEAD') return new Response(null, { headers: sized })
    return new Response(new Uint8Array(await artifacts.read(file)), { headers: sized })
  }
