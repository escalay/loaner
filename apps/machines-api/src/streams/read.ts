/**
 * Reading a log by byte offset: the cursor read (JSON, long-polling for new bytes) and the whole log as text with
 * HTTP Range (RFC 9110 §14). Both use the same offsets as the live follow (`sse.ts`), so a client can switch between
 * them without losing or repeating a byte.
 */
import { z } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { utf8Boundary, type Log } from './log.js'

export const DEFAULT_READ_BYTES = 64 * 1024
export const MAX_READ_BYTES = 1024 * 1024

export const readQuery = {
  offset: z.coerce.number().int().min(0).optional().openapi({
    description: 'The byte to start at: 0, or the `nextOffset` the last read gave. Re-reading one is safe.',
  }),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_READ_BYTES)
    .optional()
    .openapi({ description: `At most this many bytes (default ${DEFAULT_READ_BYTES}).` }),
}

export const SliceSchema = z
  .object({
    text: z
      .string()
      .openapi({ description: 'The bytes as UTF-8 text; a character split at the end waits for the next read.' }),
    offset: z
      .number()
      .int()
      .openapi({ description: 'Where `text` starts: the asked offset, or later when older bytes are no longer kept.' }),
    nextOffset: z.number().int().openapi({ description: 'Pass it as `offset` to read on.' }),
    size: z.number().int().openapi({ description: 'Bytes written so far.' }),
    skipped: z
      .number()
      .int()
      .openapi({ description: 'Bytes between the asked offset and `offset` that are no longer kept.' }),
    eof: z.boolean().openapi({ description: 'True once everything is read and nothing more will come.' }),
    note: z.string().optional().openapi({ description: 'Why the answer is empty, and what to do next.' }),
  })
  .openapi('LogSlice', { description: 'A piece of a log, read by byte offset.' })
export type Slice = z.infer<typeof SliceSchema>

/**
 * Reads from `offset`, waiting up to `waitSeconds` for bytes when there are none yet. The text never splits a
 * UTF-8 character: a cut one is left for the next read (`nextOffset` points at its first byte).
 */
export const readSlice = async (
  log: Log,
  {
    offset = 0,
    limit = DEFAULT_READ_BYTES,
    waitSeconds = 0,
    signal,
  }: { offset?: number; limit?: number; waitSeconds?: number; signal?: AbortSignal },
): Promise<Slice> => {
  await log.waitPast(offset, waitSeconds * 1000, signal)
  const slice = await log.read(offset, limit)
  const keep = slice.eof ? slice.bytes.length : utf8Boundary(slice.bytes)
  const nextOffset = slice.offset + keep
  const text = new TextDecoder().decode(slice.bytes.subarray(0, keep))
  const eof = log.ended && nextOffset >= log.size
  const note = text
    ? undefined
    : eof
      ? 'Nothing more: the log is complete.'
      : `No new bytes${waitSeconds ? ` in ${waitSeconds} s` : ''}: it is still being written. Read again from offset ${nextOffset}${waitSeconds ? '' : ', with wait=25 to wait for bytes'}.`
  return {
    text,
    offset: slice.offset,
    nextOffset,
    size: log.size,
    skipped: slice.skipped,
    eof,
    ...(note ? { note } : {}),
  }
}

/**
 * The log as plain text, with `Range: bytes=N-` or `bytes=N-M` for a part (206, `Content-Range`). A log still
 * being written reports its total as `*`, so a download can resume from where it stopped.
 */
export const serveText = async (c: Context, log: Log) => {
  const total = log.ended ? String(log.size) : '*'
  const range = /^bytes=(\d+)-(\d*)$/.exec(c.req.header('range') ?? '')
  const headers = { 'content-type': 'text/plain; charset=utf-8', 'accept-ranges': 'bytes', 'cache-control': 'no-store' }
  if (!range) {
    const slice = await log.read(0, log.size)
    return c.body(slice.bytes as Uint8Array<ArrayBuffer>, 200, {
      ...headers,
      ...(slice.skipped ? { 'x-skipped-bytes': String(slice.skipped) } : {}),
    })
  }
  const start = Number(range[1])
  const end = range[2] ? Math.min(Number(range[2]), log.size - 1) : log.size - 1
  if (start >= log.size || end < start) return c.body(null, 416, { ...headers, 'content-range': `bytes */${total}` })
  const slice = await log.read(start, end - start + 1)
  if (slice.skipped)
    return c.body(null, 416, {
      ...headers,
      'content-range': `bytes */${total}`,
      'x-first-kept-byte': String(slice.offset),
    })
  return c.body(slice.bytes as Uint8Array<ArrayBuffer>, 206, {
    ...headers,
    'content-range': `bytes ${slice.offset}-${slice.nextOffset - 1}/${total}`,
  })
}
