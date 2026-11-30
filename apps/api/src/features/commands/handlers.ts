/** The commands routes' handlers: request → runner and repo → HAL answer. */
import { z, type RouteHandler } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { decodeCursor, linksOf, newId, originOf, pageOf, pathWith, ProblemError } from '../../kit/index.js'
import {
  applyWait,
  etagOf,
  followLog,
  notModified,
  readSlice,
  resumeOffset,
  retryAfter,
  serveText,
  utf8Boundary,
  waitSeconds,
  type Log,
} from '../../kit/streams/index.js'
import type { Access } from '../access/access.js'
import type { MachinePool } from '../machines/pool.js'
import type { CommandsRepo } from './repo.js'
import { INTERPRETERS, PATH, type routes } from './routes.js'
import type { Runner, StartInput } from './runner.js'
import { statusOf, type CommandRow } from './schema.js'

type Routes = typeof routes

const TAIL_BYTES = 4 * 1024
const DEFAULT_START_WAIT = 20
const DEFAULT_TIMEOUT = 600
/** How soon a poller should look again at a command still running. */
const POLL_AFTER_SECONDS = 5
const PositionSchema = z.object({ startedAt: z.string(), id: z.string() })

/** The last few KB of a log, starting on a whole UTF-8 character. */
const tailOf = async (log: Log | undefined) => {
  if (!log) return { tail: '', bytes: 0, complete: true }
  const from = Math.max(0, log.size - TAIL_BYTES)
  const slice = await log.read(from, TAIL_BYTES)
  let start = 0
  while (from > 0 && start < slice.bytes.length && ((slice.bytes[start] ?? 0) & 0xc0) === 0x80) start++
  const bytes = slice.bytes.subarray(start)
  return {
    tail: new TextDecoder().decode(bytes.subarray(0, utf8Boundary(bytes))),
    bytes: log.size,
    complete: from === 0 && !slice.skipped,
  }
}

/** How far back a failed command's output is searched for the lines that say what went wrong. */
const ERROR_SCAN_BYTES = 256 * 1024
const MAX_ERROR_LINES = 10
const ERROR_LINE =
  /\b(error|errors|failed|failure|fatal|traceback|exception|panic|denied|not found|no such file|cannot|can't|unable to|segmentation fault|killed)\b|^E: |ERR!/i

/**
 * The lines of a failed command's output that look like the reason (errors, tracebacks, "not found"), the last ones
 * first in reading order, each with its byte offset for read_output. stdout and stderr stay merged in the order they
 * were written, so this is how an error buried in a long log is found.
 */
export const errorLinesOf = async (log: Log | undefined) => {
  if (!log || !log.size) return []
  const from = Math.max(0, log.size - ERROR_SCAN_BYTES)
  const slice = await log.read(from, ERROR_SCAN_BYTES)
  const text = new TextDecoder().decode(slice.bytes)
  const found: Array<{ offset: number; text: string }> = []
  let offset = from
  for (const line of text.split('\n')) {
    if (ERROR_LINE.test(line)) found.push({ offset, text: line.slice(0, 300) })
    offset += new TextEncoder().encode(line).length + 1
  }
  return found.slice(-MAX_ERROR_LINES)
}

const failed = (row: CommandRow) => row.state !== 'running' && !(row.state === 'exited' && row.exitCode === 0)

/** One shell word: single-quoted, any quote inside it closed and escaped. */
const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`

export const commandsHandlers = (repo: CommandsRepo, runner: Runner, machines: MachinePool, access: Access) => {
  /** The freshest row: the live one while it runs (the database has its start), else the stored one. */
  const rowOf = async (id: string): Promise<CommandRow> => {
    const row = runner.live(id)?.row ?? (await repo.get(id))
    if (!row)
      throw new ProblemError('not_found', {
        detail: `No command ${id}. GET ${PATH} lists them (machine=<id> for one machine’s).`,
      })
    return row
  }

  const deniedDuring = (row: CommandRow) => {
    const denied = machines.network.denialsOf(row.machineId, { from: row.startedAt, to: row.endedAt ?? undefined })
    return denied.length ? { networkDenials: denied } : {}
  }

  const cardOf = async (origin: string, row: CommandRow) => {
    const self = `${PATH}/${row.id}`
    const running = row.state === 'running'
    const ended = row.endedAt ? Date.parse(row.endedAt) : Date.now()
    const tail = await tailOf(runner.logOf(row.id))
    return {
      ...row,
      // The row has the count once the command ends; while it runs, the live log has it
      outputBytes: running ? tail.bytes : row.outputBytes,
      status: statusOf(row.state),
      durationMs: Math.max(0, ended - Date.parse(row.startedAt)),
      output: {
        ...tail,
        // A command that never started has no output: its reason is the error line
        ...(row.state === 'not_started'
          ? { errorLines: [{ offset: 0, text: row.endReason ?? 'it could not start' }] }
          : failed(row)
            ? { errorLines: await errorLinesOf(runner.logOf(row.id)) }
            : {}),
      },
      // Inside the machine a refusal is only a reset or a proxy's 403: say which were refused while it ran
      ...deniedDuring(row),
      _links: linksOf(origin, {
        self,
        result: self,
        machine: `/api/v1/machines/${row.machineId}`,
        output: `${self}/output?offset=0`,
        wait: running ? `${self}?wait=25` : null,
        input: running && row.interactive ? `${self}/input` : null,
        signal: running ? `${self}/signal` : null,
        // A POST with {} sends TERM: how an MCP client's tasks/cancel stops it
        cancel: running ? `${self}/signal` : null,
      }),
    }
  }

  const withPolling = (c: Context, row: CommandRow) => {
    if (row.state === 'running') retryAfter(c, POLL_AFTER_SECONDS)
  }

  /** Starts a command and answers as run_command does: 201 when it ended within the wait, else 202 to follow. */
  const startAndAnswer = async (c: Context, machineId: string, input: StartInput, wait: number | undefined) => {
    const seconds = waitSeconds(c, wait, DEFAULT_START_WAIT)
    const row = await runner.start(machineId, input)
    await runner.waitEnd(row.id, seconds)
    applyWait(c, seconds)
    const fresh = await rowOf(row.id)
    const body = await cardOf(originOf(c), fresh)
    const location = `${PATH}/${row.id}`
    if (fresh.state !== 'running') return c.json(body, 201, { location })
    withPolling(c, fresh)
    return c.json(body, 202, { location })
  }

  const start: RouteHandler<Routes['start']> = async (c) => {
    const { id: machineId } = c.req.valid('param')
    const { wait, timeoutSeconds = DEFAULT_TIMEOUT, ...input } = c.req.valid('json')
    return startAndAnswer(c, machineId, { ...input, timeoutSeconds }, wait) as never
  }

  const script: RouteHandler<Routes['script']> = async (c) => {
    const { id: machineId } = c.req.valid('param')
    const {
      script: body,
      interpreter = 'bash',
      args = [],
      failFast = true,
      wait,
      timeoutSeconds = DEFAULT_TIMEOUT,
      ...input
    } = c.req.valid('json')
    const guest = await machines.guestOf(machineId)
    // Saved where the agent can read it back, then run as one command; a missing interpreter is named before it runs
    const file = `/tmp/scripts/${newId('scr')}.${INTERPRETERS[interpreter]}`
    const saved = await guest.exec(
      '/bin/sh',
      [
        '-c',
        'command -v "$2" >/dev/null || { echo "missing $2" >&2; exit 127; }; mkdir -p /tmp/scripts && cat > "$1" && chmod 755 "$1"',
        'sh',
        file,
        interpreter,
      ],
      { input: body },
    )
    if (saved.exitCode === 127)
      throw new ProblemError('bad_request', {
        detail: `${interpreter} is not installed on ${machineId}. Install it first (install_app with ${interpreter === 'python3' ? 'python' : interpreter}, or apt-get install -y ${interpreter === 'node' ? 'nodejs' : interpreter}), or run the script with bash.`,
      })
    if (saved.exitCode !== 0)
      throw new ProblemError('bad_request', { detail: `The script could not be saved: ${saved.stderr.trim()}` })
    const strict = failFast ? (interpreter === 'bash' ? ' -e -o pipefail' : interpreter === 'sh' ? ' -e' : '') : ''
    const cmd = `exec ${interpreter}${strict} ${file}${args.map((arg) => ` ${quote(arg)}`).join('')}`
    return startAndAnswer(c, machineId, { ...input, cmd, timeoutSeconds }, wait) as never
  }

  const get: RouteHandler<Routes['get']> = async (c) => {
    const { id } = c.req.valid('param')
    const seconds = waitSeconds(c, c.req.valid('query').wait)
    const before = await rowOf(id)
    const etag = () => etagOf(runner.live(id)?.row.state ?? before.state, runner.logOf(id)?.size ?? 0)
    // A poller that already has this version waits for a change, rather than getting the same answer back
    if (before.state === 'running' && seconds) await runner.waitEnd(id, seconds)
    applyWait(c, seconds)
    const row = await rowOf(id)
    if (notModified(c, etag())) return c.body(null, 304)
    withPolling(c, row)
    return c.json(await cardOf(originOf(c), row), 200)
  }

  const list: RouteHandler<Routes['list']> = async (c) => {
    const query = c.req.valid('query')
    const rows = await repo.list({
      after: decodeCursor(query.cursor, PositionSchema),
      limit: query.limit,
      machineId: query.machine,
      state: query.state,
      owner: access.scope(c),
    })
    const last = rows[query.limit - 1]
    const origin = originOf(c)
    const next = rows.length > query.limit && last ? { startedAt: last.startedAt, id: last.id } : null
    const items = await Promise.all(
      rows.slice(0, query.limit).map((row) => cardOf(origin, runner.live(row.id)?.row ?? row)),
    )
    return c.json(pageOf({ origin, path: PATH, query, name: 'commands', items, next }), 200)
  }

  const output: RouteHandler<Routes['output']> = async (c) => {
    const { id } = c.req.valid('param')
    const query = c.req.valid('query')
    const row = await rowOf(id)
    const log = runner.logOf(id)
    if (!log)
      throw new ProblemError('not_found', {
        detail: `Command ${id} has no output log (it never started: ${row.endReason ?? 'unknown'}).`,
      })
    const accept = c.req.header('accept') ?? ''
    if (accept.includes('text/event-stream')) {
      return followLog(c, log, {
        offset: resumeOffset(c, query.offset),
        end: () => {
          const ended = runner.live(id)?.row ?? row
          return {
            state: ended.state,
            exitCode: ended.exitCode,
            signal: ended.signal,
            endReason: ended.endReason,
            size: log.size,
          }
        },
      }) as never
    }
    if (accept.includes('text/plain') && !accept.includes('json')) return (await serveText(c, log)) as never
    const seconds = waitSeconds(c, query.wait)
    applyWait(c, seconds)
    const slice = await readSlice(log, {
      offset: query.offset,
      limit: query.limit,
      waitSeconds: seconds,
      signal: c.req.raw.signal,
    })
    const self = `${PATH}/${id}/output`
    return c.json(
      {
        ...slice,
        _links: linksOf(originOf(c), {
          self: pathWith(self, { offset: slice.offset, limit: query.limit }),
          next: slice.eof ? null : pathWith(self, { offset: slice.nextOffset, limit: query.limit, wait: 25 }),
          command: `${PATH}/${id}`,
        }),
      },
      200,
    )
  }

  const input: RouteHandler<Routes['input']> = async (c) => {
    const { id } = c.req.valid('param')
    const { data, eof = false } = c.req.valid('json')
    await rowOf(id)
    await runner.input(id, data, eof)
    // A moment for the program to answer, so the tail shows its reply
    await runner.waitEnd(id, 1)
    return c.json(await cardOf(originOf(c), await rowOf(id)), 200)
  }

  const signal: RouteHandler<Routes['signal']> = async (c) => {
    const { id } = c.req.valid('param')
    const body = c.req.valid('json') ?? {}
    await rowOf(id)
    await runner.signal(id, body.signal ?? 'TERM')
    await runner.waitEnd(id, 6)
    return c.json(await cardOf(originOf(c), await rowOf(id)), 200)
  }

  return { start, script, get, list, output, input, signal }
}
