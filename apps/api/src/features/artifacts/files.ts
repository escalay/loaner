/** What an artifact may be made of: which paths and types, how big, and the title its page gives itself. */
import { createHash } from 'node:crypto'
import { ProblemError } from '../../kit/index.js'
import type { ArtifactFile } from './schema.js'

export const INDEX = 'index.html'
export const MAX_FILES = 256
export const MAX_FILE_BYTES = 16 * 1024 * 1024
export const MAX_VERSION_BYTES = 64 * 1024 * 1024
/** Paths under this are Loaner's own on an artifact's host, so no file may take one. */
export const RESERVED_PATH = '_loaner'

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  tsv: 'text/tab-separated-values; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  webm: 'video/webm',
  pdf: 'application/pdf',
  wasm: 'application/wasm',
  webmanifest: 'application/manifest+json',
}

export const typeOf = (path: string) => TYPES[path.split('.').at(-1)!.toLowerCase()] ?? 'application/octet-stream'

/** A relative path of plain names: no empty, dot or hidden part, and never one of Loaner's own. */
export const isFilePath = (path: string) =>
  path.length <= 300 &&
  path.split('/').every((part) => /^[A-Za-z0-9_~@+-][A-Za-z0-9._~@+-]*$/.test(part)) &&
  path.split('/')[0] !== RESERVED_PATH

export interface FileInput {
  path: string
  content: string
  encoding?: 'utf8' | 'base64'
}

export interface FileBytes extends ArtifactFile {
  content: Uint8Array
}

/** A file as it will be stored, or a 400 naming what is wrong with it. */
export const fileOf = ({ path, content, encoding = 'utf8' }: FileInput): FileBytes => {
  if (!isFilePath(path))
    throw new ProblemError('bad_request', {
      detail: `"${path}" can't be a file's path: use names like index.html or css/site.css (no leading slash, no "..", nothing hidden, nothing under ${RESERVED_PATH}/).`,
    })
  if (encoding === 'base64' && !/^[A-Za-z0-9+/\s]*={0,2}\s*$/.test(content))
    throw new ProblemError('bad_request', { detail: `${path} isn't valid base64.` })
  const bytes = new Uint8Array(Buffer.from(content, encoding))
  if (bytes.length > MAX_FILE_BYTES)
    throw new ProblemError('payload_too_large', {
      detail: `${path} is over ${MAX_FILE_BYTES / 1024 / 1024} MiB, the most one file may be.`,
    })
  return {
    path,
    content: bytes,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    type: typeOf(path),
  }
}

/** The files of the next version: the ones kept from the last, less `remove`, with the sent ones over them. */
export const nextFiles = (kept: ArtifactFile[], sent: ArtifactFile[], remove: string[] = []) => {
  const byPath = new Map(kept.map((file) => [file.path, file]))
  for (const path of remove) byPath.delete(path)
  for (const { path, sha256, bytes, type } of sent) byPath.set(path, { path, sha256, bytes, type })
  const files = [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : 1))
  if (!byPath.has(INDEX))
    throw new ProblemError('bad_request', { detail: `An artifact needs an ${INDEX}: it is what its URL opens.` })
  if (files.length > MAX_FILES)
    throw new ProblemError('payload_too_large', {
      detail: `${files.length} files is over the ${MAX_FILES} a version may hold.`,
    })
  const total = files.reduce((sum, file) => sum + file.bytes, 0)
  if (total > MAX_VERSION_BYTES)
    throw new ProblemError('payload_too_large', {
      detail: `The files are ${Math.ceil(total / 1024 / 1024)} MiB together, over the ${MAX_VERSION_BYTES / 1024 / 1024} MiB a version may hold.`,
    })
  return files
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }

/** What the page's own `<title>` says, if it has one. */
export const titleOf = (html: string) =>
  /<title[^>]*>([^<]*)<\/title>/i
    .exec(html)?.[1]
    ?.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => ENTITIES[name]!)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200) || undefined
