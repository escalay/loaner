/** A folder sent as a tar.gz, read into an artifact's files: plain files only, hidden ones left out. Pure. */
import { gunzipSync } from 'node:zlib'
import { ProblemError } from '../../kit/index.js'
import { MAX_VERSION_BYTES, type FileInput } from './files.js'

const BLOCK = 512
const textOf = (bytes: Uint8Array) => {
  const end = bytes.indexOf(0)
  return new TextDecoder().decode(end === -1 ? bytes : bytes.subarray(0, end))
}

/** The `path` of a pax header (`<length> path=<value>\n`), for a name too long for a tar's own field. */
const paxPath = (bytes: Uint8Array) => /(?:^|\n)\d+ path=(.*)\n/.exec(new TextDecoder().decode(bytes))?.[1]

const unzipped = (archive: Uint8Array) => {
  try {
    return new Uint8Array(gunzipSync(archive, { maxOutputLength: MAX_VERSION_BYTES * 2 }))
  } catch (error) {
    if ((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE')
      throw new ProblemError('payload_too_large', {
        detail: `The folder is over the ${MAX_VERSION_BYTES / 1024 / 1024} MiB an artifact may hold.`,
      })
    throw new ProblemError('bad_request', { detail: 'Send a tar.gz of the folder, its files at the top.' })
  }
}

export const filesIn = (archive: Uint8Array): FileInput[] => {
  const tar = unzipped(archive)
  const files: FileInput[] = []
  let longName: string | undefined
  for (let at = 0; at + BLOCK <= tar.length && tar[at] !== 0;) {
    const header = tar.subarray(at, at + BLOCK)
    const size = Number.parseInt(textOf(header.subarray(124, 136)).trim() || '0', 8)
    const type = String.fromCharCode(header[156]!)
    const start = at + BLOCK
    if (!Number.isSafeInteger(size) || size < 0 || start + size > tar.length)
      throw new ProblemError('bad_request', { detail: 'The archive is cut short: send it again.' })
    const content = tar.subarray(start, start + size)
    at = start + Math.ceil(size / BLOCK) * BLOCK
    if (type === 'x') longName = paxPath(content)
    else if (type === 'L') longName = textOf(content)
    else if (type !== 'g') {
      const prefix = textOf(header.subarray(345, 500))
      const own = `${prefix ? `${prefix}/` : ''}${textOf(header.subarray(0, 100))}`
      const path = (longName ?? own).replace(/^(\.\/)+/, '')
      longName = undefined
      const hidden = path.split('/').some((part) => part.startsWith('.') && part !== '..')
      if ((type === '0' || type === '\0') && path && !hidden)
        files.push({ path, content: Buffer.from(content).toString('base64'), encoding: 'base64' })
    }
  }
  return files
}
