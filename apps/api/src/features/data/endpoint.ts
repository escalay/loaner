/**
 * The data calls a page or an app's server makes: `read` (several documents and queries at once), `write`, `acquire`,
 * and `live`, a stream that names what changed so the caller reads it again. Who is asking is decided by whoever
 * mounts this (a visitor's cookie, an app's token) and asked anew for every call and every event, so access taken away
 * ends at once.
 */
import type { z } from '@hono/zod-openapi'
import { PROBLEMS, ProblemError } from '../../kit/index.js'
import { AcquireSchema, OpsSchema, ReadSchema } from './schema.js'
import { accessTo } from './rules.js'
import type { DataStore, Op, Reader } from './store.js'

const MAX_BODY_BYTES = 4 * 1024 * 1024
const HEARTBEAT_MS = 20_000
const MAX_LIVE = 500
/** What one caller may write, and read, in a burst and then each second; visitors who can't be told apart share more. */
const WRITES = { burst: 200, perSecond: 20 }
const READS = { burst: 400, perSecond: 40 }
const SHARED = 10

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  })

/** A problem as a page's script reads it: a stable `code` and a sentence. */
export const refused = (error: unknown) => {
  if (!(error instanceof ProblemError)) {
    console.error(error)
    return json({ code: 'unavailable', message: 'Something failed on the server. Try again in a moment.' }, 500)
  }
  const { reason, ...extensions } = error.options.extensions ?? {}
  return json(
    { code: reason ?? error.code, message: error.message, ...extensions },
    PROBLEMS[error.code].status,
    error.options.headers,
  )
}

/** A request's JSON body as a schema reads it, or a problem that names the first thing wrong. */
export const bodyOf = async <Schema extends z.ZodTypeAny>(
  request: Request,
  schema: Schema,
): Promise<z.infer<Schema>> => {
  const tooLarge = new ProblemError('payload_too_large', {
    detail: `A call carries at most ${MAX_BODY_BYTES / 1024 / 1024} MiB.`,
  })
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) throw tooLarge
  const text = await request.text()
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) throw tooLarge
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new ProblemError('bad_request', { detail: 'The body isn’t valid JSON.' })
  }
  const parsed = schema.safeParse(body)
  if (parsed.success) return parsed.data as z.infer<Schema>
  const [issue] = parsed.error.issues
  throw new ProblemError('bad_request', { detail: `${issue?.path.join('.') || 'The body'}: ${issue?.message}` })
}

/** Lets a caller write in bursts, then at a steady pace. */
const pace = ({ burst, perSecond }: { burst: number; perSecond: number }, says: string) => {
  const left = new Map<string, { tokens: number; at: number }>()
  return (who: string, cost: number, share = 1) => {
    const [BURST, PER_SECOND] = [burst * share, perSecond * share]
    const now = Date.now()
    const last = left.get(who) ?? { tokens: BURST, at: now }
    const tokens = Math.min(BURST, last.tokens + ((now - last.at) / 1000) * PER_SECOND)
    if (tokens < cost)
      throw new ProblemError('too_many_requests', {
        detail: says,
        headers: { 'retry-after': String(Math.ceil((cost - tokens) / PER_SECOND)) },
      })
    left.delete(who)
    left.set(who, { tokens: tokens - cost, at: now })
    if (left.size > 10_000) left.delete(left.keys().next().value!)
  }
}

export const createDataEndpoint = (store: DataStore) => {
  const spend = pace(WRITES, 'Too many writes: save when something really changed, and join quick changes into one.')
  const spendRead = pace(READS, 'Too many reads: follow with onSnapshot instead of asking again and again.')
  const streams = new Map<string, number>()

  /** Names each change this caller may see; `also` adds the mounter's own events. */
  const live = (
    name: string,
    readerOf: () => Promise<Reader>,
    also?: (send: (event: string, data: unknown) => void) => () => void,
  ) => {
    const count = streams.get(name) ?? 0
    if (count >= MAX_LIVE)
      throw new ProblemError('too_many_requests', { detail: 'Too many people are following this at once.' })
    streams.set(name, count + 1)
    let stop = () => {}
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const write = (text: string) => {
          try {
            controller.enqueue(encoder.encode(text))
          } catch {
            stop()
          }
        }
        const send = (event: string, data: unknown) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
        const unlisten = store.listen(name, (paths) => {
          readerOf().then(
            ({ viewer, rules }) => {
              const seen = paths.filter((path) => accessTo(rules, viewer, path).read)
              if (seen.length || !paths.length) send('change', { paths: seen })
            },
            // Who is asking can't be told now: the page comes back and reads everything again
            () => {
              stop()
              controller.close()
            },
          )
        })
        const unlistenAlso = also?.(send)
        const beat = setInterval(() => write(': still here\n\n'), HEARTBEAT_MS)
        beat.unref()
        stop = () => {
          stop = () => {}
          clearInterval(beat)
          unlisten()
          unlistenAlso?.()
          const left = (streams.get(name) ?? 1) - 1
          if (left) streams.set(name, left)
          else streams.delete(name)
        }
        send('ready', {})
      },
      cancel: () => stop(),
    })
    return new Response(body, {
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' },
    })
  }

  return async (
    request: Request,
    call: string,
    {
      name,
      readerOf,
      also,
      from,
    }: {
      name: string
      /** The visitor's address, where a proxy in front says it. */
      from?: string
      readerOf: () => Promise<Reader>
      also?: (send: (event: string, data: unknown) => void) => () => void
    },
  ): Promise<Response | undefined> => {
    if (call === 'live' && request.method === 'GET') return live(name, readerOf, also)
    if (request.method !== 'POST') return undefined
    const reader = await readerOf()
    const who = `${name}/${reader.viewer.id ?? ''}`
    if (call === 'read') {
      const { reads } = await bodyOf(request, ReadSchema)
      spendRead(reader.viewer.id ? who : `${who}${from ?? ''}`, reads.length, reader.viewer.id || from ? 1 : SHARED)
      return json({
        results: reads.map((read) =>
          'doc' in read ? { doc: store.get(name, read.doc, reader) ?? null } : store.query(name, read, reader),
        ),
      })
    }
    if (call === 'write') {
      const ops = (await bodyOf(request, OpsSchema)) as Op[]
      spend(who, ops.length)
      return json({ written: store.write(name, ops, reader) })
    }
    if (call === 'acquire') {
      const { path, holder, ttlMs } = await bodyOf(request, AcquireSchema)
      spend(who, 1)
      return json(store.acquire(name, path, holder, ttlMs, reader))
    }
    return undefined
  }
}
export type DataEndpoint = ReturnType<typeof createDataEndpoint>
