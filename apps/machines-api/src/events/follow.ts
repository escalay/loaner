/**
 * Following the feed live with Server-Sent Events: each event's `id` is its `seq`, so a reconnect with
 * `Last-Event-ID` (browsers send it themselves) or `?after=` picks up after the last one it got, missing none.
 *
 * @example
 * if (accept.includes('text/event-stream')) return followEvents(c, events, { ...filter, after: resumeAfter(c, query.after) })
 */
import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { EventQuery, Events } from './store.js'

/** Where a follow resumes: `Last-Event-ID` wins over the query, as a reconnecting browser sends both. */
export const resumeAfter = (c: Context, query: number | undefined) => {
  const last = Number(c.req.header('last-event-id'))
  return Number.isInteger(last) && last >= 0 ? last : (query ?? 0)
}

/** Streams matching events as they happen (`event: <type>`, `id: <seq>`), with a heartbeat comment while it is quiet. */
export const followEvents = (
  c: Context,
  events: Events,
  filter: EventQuery,
  { heartbeatMs = 15_000, retryMs = 3_000 }: { heartbeatMs?: number; retryMs?: number } = {},
) => {
  c.header('cache-control', 'no-store')
  c.header('x-accel-buffering', 'no')
  return streamSSE(c, async (stream) => {
    const quit = new AbortController()
    stream.onAbort(() => quit.abort())
    let after = filter.after ?? 0
    await stream.writeSSE({ event: 'open', data: JSON.stringify({ after }), retry: retryMs })
    while (!quit.signal.aborted) {
      const page = await events.read({ ...filter, after }, { waitSeconds: heartbeatMs / 1000, signal: quit.signal })
      if (quit.signal.aborted) break
      if (!page.events.length) {
        await stream.write(': quiet\n\n')
        continue
      }
      for (const event of page.events)
        await stream.writeSSE({ event: event.type, id: String(event.seq), data: JSON.stringify(event) })
      after = page.nextAfter
    }
  })
}
