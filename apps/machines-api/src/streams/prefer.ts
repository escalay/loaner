/**
 * How long a request may wait, the way RFC 7240 says: `Prefer: wait=N` (or `respond-async` for no wait), with a
 * `?wait=N` query as the twin an agent can always send. The answer says what was applied (`Preference-Applied`).
 * Also `Retry-After` for work still going, and ETags so polling a thing that hasn't changed costs a 304.
 */
import type { Context } from 'hono'

/** The longest a request waits: under the ~30 s a proxy or client commonly gives up after. */
export const MAX_WAIT_SECONDS = 25

/** Seconds this request may wait: the query's, else `Prefer: wait=N`, else `fallback`; `respond-async` means 0. */
export const waitSeconds = (c: Context, query: number | undefined, fallback = 0) => {
  const prefer = c.req.header('prefer') ?? ''
  const fromHeader = /(?:^|[,;\s])wait=(\d+)/i.exec(prefer)?.[1]
  const asked = query ?? (/respond-async/i.test(prefer) ? 0 : fromHeader !== undefined ? Number(fromHeader) : fallback)
  return Math.max(0, Math.min(MAX_WAIT_SECONDS, asked))
}

/** Says how long the server was willing to wait (`Preference-Applied: wait=N`). */
export const applyWait = (c: Context, seconds: number) => c.header('preference-applied', `wait=${seconds}`)

/** Tells a poller when to look again while the work goes on. */
export const retryAfter = (c: Context, seconds: number) => c.header('retry-after', String(seconds))

/** A weak ETag over the parts of an answer that change; `notModified` is true when the caller already has it. */
export const etagOf = (...parts: Array<string | number | null | undefined>) =>
  `W/"${parts.map((p) => p ?? '').join('-')}"`

export const notModified = (c: Context, etag: string) => {
  c.header('etag', etag)
  return (c.req.header('if-none-match') ?? '')
    .split(',')
    .map((tag) => tag.trim())
    .includes(etag)
}
