/** The commands routes as OpenAPI contracts: start, check, read output, answer prompts, stop. */
import { createRoute, z } from '@hono/zod-openapi'
import { cursorQuery, HAL_JSON, limitQuery, LinksSchema, pageSchema, problemResponses } from '../../kit/index.js'
import { readQuery, SliceSchema } from '../../kit/streams/index.js'
import { id as machineParam, PATH as MACHINES } from '../machines/routes.js'
import { COMMAND_STATES } from './schema.js'
import { SIGNALS } from './runner.js'

export const PATH = '/api/v1/commands'
export const TAG = 'Commands'
export const startPath = (machineId: string) => `${MACHINES}/${encodeURIComponent(machineId)}/commands`

const waitQuery = z.coerce
  .number()
  .int()
  .min(0)
  .max(25)
  .optional()
  .openapi({ description: 'Seconds to wait for a change before answering (0 to 25). `Prefer: wait=N` says the same.' })

export const CommandSchema = z
  .object({
    id: z.string().openapi({ example: 'cmd_0mhz3k2bqtxyzabcdefgh' }),
    machineId: z.string(),
    cmd: z.string(),
    cwd: z.string().nullable(),
    status: z.enum(['running', 'done', 'failed']).openapi({
      description:
        '`running`, then `done` (it ran to an end: read `state` and `exitCode`) or `failed` (it never started, or its machine went).',
    }),
    state: z.enum(COMMAND_STATES).openapi({
      description:
        '`exited` (see `exitCode`), `killed` (a signal stopped it), `timed_out`, `lost` (its machine ended or the server restarted), `not_started`.',
    }),
    exitCode: z
      .number()
      .int()
      .nullable()
      .openapi({ description: 'The exit code once it exited on its own; 0 is success.' }),
    signal: z.string().nullable().openapi({ description: 'The signal that ended it, if one did (TERM, KILL, INT…).' }),
    endReason: z.string().nullable().openapi({ description: 'Why it ended, when it wasn’t a plain exit.' }),
    interactive: z.boolean().openapi({ description: 'Its stdin is open for POST …/input.' }),
    timeoutSeconds: z.number().int().openapi({ description: 'It is stopped after this long; 0 means never.' }),
    startedAt: z.string(),
    endedAt: z.string().nullable(),
    durationMs: z.number().int().openapi({ description: 'How long it has run, or ran.' }),
    output: z
      .object({
        tail: z.string().openapi({ description: 'The last few KB it printed (stdout and stderr together, in order).' }),
        bytes: z.number().int().openapi({ description: 'Everything it has printed so far, in bytes.' }),
        complete: z.boolean().openapi({ description: 'True when `tail` is all of it.' }),
        errorLines: z
          .array(z.object({ offset: z.number().int(), text: z.string() }))
          .optional()
          .openapi({
            description:
              'When it failed: the lines of its output that look like the reason (error, Traceback, not found…), each with its byte offset for reading around it. Output stays in the order it was written, stdout and stderr together.',
          }),
      })
      .openapi({ description: 'Its output at a glance; GET …/output reads all of it by offset.' }),
    networkDenials: z
      .array(
        z.object({
          at: z.string(),
          host: z.string(),
          port: z.number().int(),
          kind: z.string(),
          why: z.string(),
          allow: z.string(),
        }),
      )
      .optional()
      .openapi({
        description:
          'Connections its machine refused while it ran (inside: a reset, or a 403 from its proxy), each with the change that allows it.',
      }),
    _links: LinksSchema,
  })
  .openapi('Command', { description: 'A shell command running, or run, on a machine.' })

const CommandPageSchema = pageSchema('CommandPage', 'commands', CommandSchema, 'Commands, the newest first.')

const StartSchema = z
  .object({
    cmd: z.string().min(1).max(100_000).openapi({
      description: 'A shell command line (sh -c), run as "user" in the home folder.',
      example: 'apt-get install -y python3',
    }),
    cwd: z.string().optional().openapi({ description: 'Where it runs (default the home folder).' }),
    env: z.record(z.string(), z.string()).optional().openapi({ description: 'Extra environment variables.' }),
    stdin: z.string().optional().openapi({ description: 'Text given to its stdin, which then closes.' }),
    interactive: z
      .boolean()
      .optional()
      .openapi({ description: 'Keep stdin open so POST …/input can answer its prompts.' }),
    timeoutSeconds: z.number().int().min(0).max(86_400).optional().openapi({
      description: 'Stop it after this long (default 600). 0: never, for a server that runs until you stop it.',
    }),
    wait: waitQuery.openapi({
      description: 'Seconds to wait for it to finish before answering 202 (default 20, at most 25).',
    }),
  })
  .openapi('CommandInput', { description: 'A command to run on a machine.' })

/** The languages a script runs in, and the file extension each is written with. */
export const INTERPRETERS = { bash: 'sh', sh: 'sh', python3: 'py', node: 'js' } as const

const ScriptSchema = z
  .object({
    script: z.string().min(1).max(1_000_000).openapi({
      description: 'The whole script, as many lines as it takes: a loop over files, a set of setup steps, a data job.',
      example: 'for f in data/*.csv; do\n  wc -l "$f"\ndone',
    }),
    interpreter: z
      .enum(Object.keys(INTERPRETERS) as [keyof typeof INTERPRETERS, ...Array<keyof typeof INTERPRETERS>])
      .optional()
      .openapi({
        description:
          'What runs it: bash (default), sh, node (there already), or python3 (install it first: install_app python).',
      }),
    args: z.array(z.string()).max(200).optional().openapi({ description: 'Its arguments ($1… or sys.argv[1:]).' }),
    failFast: z.boolean().optional().openapi({
      description: 'bash and sh: stop at the first command that fails (set -e, and pipefail for bash). Default true.',
    }),
    cwd: z.string().optional().openapi({ description: 'Where it runs (default the home folder).' }),
    env: z.record(z.string(), z.string()).optional().openapi({ description: 'Extra environment variables.' }),
    stdin: z.string().optional().openapi({ description: 'Text given to its stdin, which then closes.' }),
    timeoutSeconds: z.number().int().min(0).max(86_400).optional().openapi({
      description: 'Stop it after this long (default 600). 0: never.',
    }),
    wait: waitQuery.openapi({
      description: 'Seconds to wait for it to finish before answering 202 (default 20, at most 25).',
    }),
  })
  .openapi('ScriptInput', { description: 'A script to run on a machine as one command.' })

const SliceWithLinksSchema = SliceSchema.extend({ _links: LinksSchema }).openapi('CommandOutput', {
  description: 'A piece of a command’s output, read by byte offset.',
})

const commandId = z
  .string()
  .min(1)
  .max(80)
  .openapi({ description: 'The command’s id, from run_command or list_commands.' })
const ok = <Schema extends z.ZodTypeAny>(description: string, schema: Schema) => ({
  content: { [HAL_JSON]: { schema } },
  description,
})

export const routes = {
  start: createRoute({
    method: 'post',
    path: `${MACHINES}/{id}/commands`,
    operationId: 'runCommand',
    tags: [TAG],
    summary: 'Run a command',
    description:
      'Starts a shell command and waits up to `wait` seconds for it. Done by then: 201 with its exit code and output. Still running: 202 with `Location` (GET it with wait=25 until `status` is not running) and `Retry-After`. Send an `Idempotency-Key` to make a retry safe: it never runs twice.',
    request: {
      params: z.object({ id: machineParam }),
      body: { required: true, content: { 'application/json': { schema: StartSchema } } },
    },
    responses: {
      201: ok('It finished within the wait.', CommandSchema),
      202: ok('It is still running: follow `Location`.', CommandSchema),
      ...problemResponses(400, 401, 404, 410),
    },
  }),
  script: createRoute({
    method: 'post',
    path: `${MACHINES}/{id}/scripts`,
    operationId: 'runScript',
    tags: [TAG],
    summary: 'Run a script',
    description:
      'Runs a whole script (bash by default, or sh, python3, node) as one command: bulk work in one call instead of many. It is saved on the machine (its path is in `cmd`) and then runs like any command: 201 when done within `wait`, else 202 with `Location` to follow; output by offset; `errorLines` when it fails. bash and sh stop at the first failing line unless `failFast` is false.',
    request: {
      params: z.object({ id: machineParam }),
      body: { required: true, content: { 'application/json': { schema: ScriptSchema } } },
    },
    responses: {
      201: ok('It finished within the wait.', CommandSchema),
      202: ok('It is still running: follow `Location`.', CommandSchema),
      ...problemResponses(400, 401, 404, 410),
    },
  }),
  get: createRoute({
    method: 'get',
    path: `${PATH}/{id}`,
    operationId: 'getCommand',
    tags: [TAG],
    summary: 'One command',
    description:
      'A command’s status, exit code and the end of its output. With `wait`, a running command is watched for up to that many seconds and answered as soon as it ends, so one call per 25 s is enough to follow it. `If-None-Match` with its ETag answers 304 while nothing changed.',
    request: { params: z.object({ id: commandId }), query: z.object({ wait: waitQuery }) },
    responses: {
      200: ok('The command.', CommandSchema),
      304: { description: 'Nothing changed since that ETag.' },
      ...problemResponses(401, 404),
    },
  }),
  list: createRoute({
    method: 'get',
    path: PATH,
    operationId: 'listCommands',
    tags: [TAG],
    summary: 'Commands',
    description:
      'Commands, the newest first. `machine` and `state=running` find what is still going after you lost track.',
    request: {
      query: z.object({
        machine: z.string().optional().openapi({ description: 'Only this machine’s commands.' }),
        state: z
          .enum(COMMAND_STATES)
          .optional()
          .openapi({ description: 'Only commands in this state; `running` finds what still goes.' }),
        limit: limitQuery({ fallback: 50, max: 100 }),
        cursor: cursorQuery,
      }),
    },
    responses: { 200: ok('A page of commands.', CommandPageSchema), ...problemResponses(400, 401) },
  }),
  output: createRoute({
    method: 'get',
    path: `${PATH}/{id}/output`,
    operationId: 'readOutput',
    tags: [TAG],
    summary: 'Read its output',
    description: [
      'Everything the command printed, by byte offset, three ways with the same offsets:',
      '- JSON (default): a piece from `offset`; pass `nextOffset` back to read on. `wait` waits for new bytes. Re-reading an offset is safe.',
      '- `Accept: text/event-stream`: follow it live. Each `output` event’s `id` is the offset after it; reconnect with `Last-Event-ID` to resume. `end` carries its exit.',
      '- `Accept: text/plain`: the whole log; `Range: bytes=N-` resumes a download.',
    ].join('\n'),
    request: { params: z.object({ id: commandId }), query: z.object({ ...readQuery, wait: waitQuery }) },
    responses: {
      200: {
        description: 'The output, as asked for.',
        content: {
          [HAL_JSON]: { schema: SliceWithLinksSchema },
          'text/event-stream': { schema: z.string().openapi({ description: 'open, output, end events.' }) },
          'text/plain': { schema: z.string() },
        },
      },
      206: { description: 'The asked byte range.', content: { 'text/plain': { schema: z.string() } } },
      ...problemResponses(401, 404, 416),
    },
  }),
  input: createRoute({
    method: 'post',
    path: `${PATH}/{id}/input`,
    operationId: 'sendInput',
    tags: [TAG],
    summary: 'Type into it',
    description:
      'Writes to the stdin of a command started with `interactive: true` (answer a prompt; end lines with \\n). `eof` closes its stdin.',
    request: {
      params: z.object({ id: commandId }),
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z
              .object({
                data: z.string().max(1_000_000).openapi({ description: 'What to type; end a line with \\n.' }),
                eof: z.boolean().optional().openapi({ description: 'Close its stdin after this.' }),
              })
              .openapi('CommandInputText', { description: 'Text for a command’s stdin.' }),
          },
        },
      },
    },
    responses: { 200: ok('The command.', CommandSchema), ...problemResponses(400, 401, 404, 409) },
  }),
  signal: createRoute({
    method: 'post',
    path: `${PATH}/{id}/signal`,
    operationId: 'signalCommand',
    tags: [TAG],
    summary: 'Stop it',
    description:
      'Sends a signal to the command and everything it started (TERM by default; KILL follows after 5 s if it hangs on). Answers once it ended, or after 6 s.',
    request: {
      params: z.object({ id: commandId }),
      body: {
        required: false,
        content: {
          'application/json': {
            schema: z
              .object({
                signal: z
                  .enum(SIGNALS)
                  .optional()
                  .openapi({ description: 'TERM (default), INT (like Ctrl-C), KILL or HUP.' }),
              })
              .openapi('CommandSignal', { description: 'Which signal to send.' }),
          },
        },
      },
    },
    responses: { 200: ok('The command.', CommandSchema), ...problemResponses(400, 401, 404, 409) },
  }),
}
