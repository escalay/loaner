/**
 * Where a document lives: `collection/id`, nested as `boards/b1/columns/c2`. An even number of parts names a
 * document, an odd number a collection. Pure.
 */
import { ProblemError } from '../../kit/index.js'

const PART = /^[A-Za-z0-9_.~:@+-]{1,200}$/
const MAX_PARTS = 16
const MAX_LENGTH = 1_000

const partsOf = (path: string) => {
  const parts = path.split('/')
  const wrong = parts.find((part) => !PART.test(part) || part === '.' || part === '..')
  if (wrong !== undefined || parts.length > MAX_PARTS || path.length > MAX_LENGTH)
    throw new ProblemError('bad_request', {
      detail: `"${path.slice(0, 120)}" isn't a path: use up to ${MAX_PARTS} parts of letters, digits and _ - . ~ : @ +, joined by slashes.`,
    })
  return parts
}

export const isPath = (path: string) => {
  try {
    return partsOf(path).length > 0
  } catch {
    return false
  }
}

/** A document's path, or a 400 that says how many parts it needs. */
export const documentPath = (path: string) => {
  const parts = partsOf(path)
  if (parts.length % 2)
    throw new ProblemError('bad_request', {
      detail: `"${path}" names a collection (${parts.length} ${parts.length === 1 ? 'part' : 'parts'}): a document has an even number, like tasks/t1.`,
    })
  return path
}

export const collectionPath = (path: string) => {
  const parts = partsOf(path)
  if (parts.length % 2 === 0)
    throw new ProblemError('bad_request', {
      detail: `"${path}" names a document (${parts.length} parts): a collection has an odd number, like tasks or boards/b1/columns.`,
    })
  return path
}

export const collectionOf = (path: string) => path.slice(0, path.lastIndexOf('/'))
export const idOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
