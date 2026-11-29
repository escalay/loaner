/**
 * Editing text the way models already know from Anthropic's text editor tool: replace one exact piece of text, or
 * insert after a line. Its two errors are the tool's own words, so an agent knows what to do next. Pure: no machine.
 */
import { ProblemError } from '../../kit/index.js'

export interface Replace {
  oldText: string
  newText: string
  /** Replace every match instead of asking for a unique one. */
  replaceAll?: boolean
}

export type EditRequest = { edits: Replace[] } | { insertAfterLine: number; text: string }

/** The text editor tool's words when the text is not in the file. */
export const NO_MATCH = 'Error: No match found for replacement. Please check your text and try again.'
/** …and when it is there more than once. */
export const manyMatches = (count: number) =>
  `Error: Found ${count} matches for replacement text. Please provide more context to make a unique match.`

/** Lines a snippet shows around a change. */
const CONTEXT_LINES = 4

const countOf = (haystack: string, needle: string) => {
  let count = 0
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) count++
  return count
}

const lineAt = (content: string, offset: number) => content.slice(0, offset).split('\n').length

/**
 * Applies every edit in order, or none: the new content, and the line range each change landed on (in the new
 * content), for a snippet.
 */
export const applyEdit = (
  content: string,
  request: EditRequest,
): { content: string; changed: Array<[number, number]> } => {
  if ('insertAfterLine' in request) {
    const lines = content.split('\n')
    const total = content.endsWith('\n') ? lines.length - 1 : lines.length
    if (request.insertAfterLine > total)
      throw new ProblemError('unprocessable', {
        detail: `Error: insertAfterLine ${request.insertAfterLine} is past the end of the file, which has ${total} lines. Use 0 to ${total}.`,
      })
    const inserted = request.text.endsWith('\n') ? request.text : `${request.text}\n`
    const before = lines.slice(0, request.insertAfterLine).join('\n')
    const after = lines.slice(request.insertAfterLine).join('\n')
    const next = `${before}${request.insertAfterLine ? '\n' : ''}${inserted}${after}`
    const added = inserted.split('\n').length - 1
    return { content: next, changed: [[request.insertAfterLine + 1, request.insertAfterLine + added]] }
  }
  let next = content
  const ranges: Array<{ start: number; end: number }> = []
  for (const [index, edit] of request.edits.entries()) {
    const where = request.edits.length > 1 ? ` (edit ${index + 1} of ${request.edits.length})` : ''
    if (!edit.oldText)
      throw new ProblemError('bad_request', { detail: `oldText is empty${where}: name the text to replace.` })
    const count = countOf(next, edit.oldText)
    if (count === 0)
      throw new ProblemError('unprocessable', {
        detail: `${NO_MATCH}${where}`,
        extensions: { edit: index, matches: 0 },
      })
    if (count > 1 && !edit.replaceAll)
      throw new ProblemError('unprocessable', {
        detail: `${manyMatches(count)}${where} Or send replaceAll: true to change all of them.`,
        extensions: { edit: index, matches: count },
      })
    const at = next.indexOf(edit.oldText)
    const delta = edit.newText.length - edit.oldText.length
    next = edit.replaceAll
      ? next.split(edit.oldText).join(edit.newText)
      : next.slice(0, at) + edit.newText + next.slice(at + edit.oldText.length)
    // Earlier changes after this one move with it
    for (const range of ranges)
      if (range.start > at) Object.assign(range, { start: range.start + delta, end: range.end + delta })
    ranges.push({ start: at, end: at + edit.newText.length })
  }
  return {
    content: next,
    changed: ranges.map(({ start, end }) => [lineAt(next, start), lineAt(next, Math.max(start, end - 1))]),
  }
}

/** The lines around each change, numbered: what the agent sees to check its edit. */
export const snippetsOf = (content: string, changed: Array<[number, number]>) => {
  const lines = content.split('\n')
  return changed.map(([first, last]) => {
    const start = Math.max(1, first - CONTEXT_LINES)
    const end = Math.min(lines.length, last + CONTEXT_LINES)
    return { startLine: start, text: lines.slice(start - 1, end).join('\n') }
  })
}

/** Lines numbered from `startLine`, as `cat -n` prints them. */
export const numbered = (text: string, startLine: number) =>
  text
    .split('\n')
    .map((line, index) => `${String(startLine + index).padStart(6)}\t${line}`)
    .join('\n')
