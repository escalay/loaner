/** The commands routes as MCP tools. Each answer says what happened and what to call next. */
import { z } from '@hono/zod-openapi'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { machineId } from '../machines/tools.js'
import { PATH, startPath } from './routes.js'

type Card = {
  id: string
  machineId: string
  cmd: string
  status: 'running' | 'done' | 'failed'
  state: string
  exitCode: number | null
  signal: string | null
  endReason: string | null
  durationMs: number
  output: { tail: string; bytes: number; complete: boolean; errorLines?: { offset: number; text: string }[] }
  networkDenials?: { host: string; port: number; why: string; allow: string }[]
}
type Slice = {
  text: string
  offset: number
  nextOffset: number
  size: number
  skipped: number
  eof: boolean
  note?: string
}
type Page = { _embedded: { commands: Card[] }; _links: { next?: { href: string } } }

const seconds = (ms: number) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`)
const kb = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`)
const verdict = (c: Card) =>
  c.state === 'running'
    ? `still running after ${seconds(c.durationMs)}`
    : c.state === 'exited'
      ? `exited ${c.exitCode} after ${seconds(c.durationMs)}${c.exitCode === 0 ? '' : ' (failed)'}`
      : `${c.state.replace('_', ' ')}${c.signal ? ` by SIG${c.signal}` : ''} after ${seconds(c.durationMs)}${c.endReason ? `: ${c.endReason}` : ''}`

/** A set-up this long is worth keeping: an install that took over a minute and worked. */
const INSTALLS =
  /\b(apt(-get)? install|apk add|pip3? install|npm (i|install|ci)\b|pnpm (i|install|add)\b|cargo (install|build)|go install|rustup|uv (pip install|sync))/
const keepHint = (c: Card) =>
  c.state === 'exited' && c.exitCode === 0 && c.durationMs > 60_000 && INSTALLS.test(c.cmd)
    ? `That set-up took ${seconds(c.durationMs)}: save_snapshot this machine now, and start the next ones with fromSnapshot instead of installing again.`
    : ''

/** The whole answer for a command: what it is, how it ended or that it runs, its output's end, and the next call. */
export const commandSummary = (c: Card) => {
  const head = `${c.id} on ${c.machineId}: ${verdict(c)}`
  const output = c.output.bytes
    ? `--- output${c.output.complete ? '' : ` (last ${kb(c.output.tail.length)} of ${kb(c.output.bytes)})`} ---\n${c.output.tail.replace(/\n$/, '')}\n---`
    : '(no output yet)'
  // A long log's tail may not hold the error: name the lines that do, with where to read around them
  const errors =
    c.output.errorLines?.length && !c.output.complete
      ? `--- lines that look like the error ---\n${c.output.errorLines.map((line) => `@${line.offset}: ${line.text}`).join('\n')}\n(read_output with one of those offsets reads around it)`
      : ''
  const next =
    c.state === 'running'
      ? `Next: get_command {"id":"${c.id}","wait":25} until it ends; read_output {"id":"${c.id}","offset":${c.output.bytes},"wait":25} for new output as it comes; signal_command to stop it.`
      : c.output.complete
        ? ''
        : `Earlier output: read_output {"id":"${c.id}","offset":0}.`
  const denied = c.networkDenials?.length
    ? `--- the machine refused these connections while it ran (inside: a reset, or a 403 from its proxy) ---\n${c.networkDenials.map((d) => `${d.host}:${d.port}: ${d.why}. To allow: ${d.allow}`).join('\n')}`
    : ''
  return [head, output, errors, denied, next, keepHint(c)].filter(Boolean).join('\n')
}

const id = z.string().describe('The command’s id (cmd_…), from run_command or list_commands.')

export const commandsTools: McpTool[] = [
  mcpTool({
    name: 'run_command',
    title: 'Run a command',
    description:
      'Runs a shell command on a machine as "user" (passwordless sudo) in the home folder, and answers with its exit code and output when it finishes. A long one (an install, a build, a test suite) keeps running in the background: you get its id and how to follow it. Servers: timeoutSeconds 0. Never start an interactive editor; for prompts use interactive: true and send_input.',
    input: z.object({
      machine: machineId,
      cmd: z.string().describe('The shell command line, e.g. "apt-get install -y python3 && python3 --version".'),
      cwd: z.string().optional().describe('Where to run it (default the home folder).'),
      env: z
        .record(z.string(), z.string())
        .optional()
        .describe('Environment variables for this command only, e.g. {"TOKEN": "…"}. Never stored or listed.'),
      timeoutSeconds: z
        .number()
        .int()
        .optional()
        .describe('Stop it after this long (default 600). 0: never (a server).'),
      stdin: z.string().optional().describe('Text for its stdin.'),
      interactive: z.boolean().optional().describe('Keep stdin open for send_input.'),
      wait: z
        .number()
        .int()
        .min(0)
        .max(25)
        .optional()
        .describe('Seconds to wait for it before answering (default 20).'),
    }),
    annotations: { openWorldHint: true },
    cli: {
      name: 'command run',
      examples: [{ run: 'command run <machine> --cmd "uname -a"', about: 'Run one command and see its output' }],
    },
    call: ({ machine, ...body }) => ({ method: 'POST', path: startPath(machine), body }),
    summarize: commandSummary,
  }),
  mcpTool({
    name: 'run_script',
    title: 'Run a script',
    description:
      'Runs a whole script on a machine as one command: bulk or multi-step work (a loop over files, setup steps, a data job) in one call instead of many run_command calls. bash by default (or sh, python3, node); bash and sh stop at the first failing line (failFast). Answers like run_command: the exit code and output when it ends, or its id to follow. The script is saved on the machine; cmd names its path.',
    input: z.object({
      machine: machineId,
      script: z.string().describe('The whole script, many lines.'),
      interpreter: z.enum(['bash', 'sh', 'python3', 'node']).optional().describe('What runs it (default bash).'),
      args: z.array(z.string()).optional().describe('Its arguments.'),
      failFast: z.boolean().optional().describe('bash/sh: stop at the first failing command (default true).'),
      cwd: z.string().optional().describe('Where to run it (default the home folder).'),
      env: z
        .record(z.string(), z.string())
        .optional()
        .describe('Environment variables for this command only, e.g. {"TOKEN": "…"}. Never stored or listed.'),
      timeoutSeconds: z.number().int().optional().describe('Stop it after this long (default 600). 0: never.'),
      wait: z
        .number()
        .int()
        .min(0)
        .max(25)
        .optional()
        .describe('Seconds to wait for it before answering (default 20).'),
    }),
    annotations: { openWorldHint: true, idempotentHint: false },
    route: 'POST /api/v1/machines/{id}/scripts',
    cli: {
      name: 'command script',
      examples: [
        { run: 'command script <machine> --script "set -x; uname -a; df -h"', about: 'Run several steps in one go' },
      ],
    },
    call: ({ machine, ...body }) => ({
      method: 'POST',
      path: `/api/v1/machines/${encodeURIComponent(machine)}/scripts`,
      body,
    }),
    summarize: commandSummary,
  }),
  mcpTool({
    name: 'get_command',
    title: 'Check a command',
    description:
      'A command’s status, exit code and the end of its output. wait=25 waits for it to end (answering as soon as it does), so one call per 25 s follows a long one.',
    input: z.object({
      id,
      wait: z.number().int().min(0).max(25).optional().describe('Seconds to wait for it to end (0 to 25).'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'command view', examples: [{ run: 'command view <id> --wait 25', about: 'Wait for it to end' }] },
    call: ({ id, wait }) => ({ path: `${PATH}/${encodeURIComponent(id)}`, query: { wait } }),
    summarize: commandSummary,
  }),
  mcpTool({
    name: 'read_output',
    title: 'Read output',
    description:
      'Reads a command’s output (stdout and stderr together) from a byte offset: start at 0, then pass back nextOffset. With wait it waits for new output, so it follows a running command without missing or repeating anything.',
    input: z.object({
      id,
      offset: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('The byte to start at: 0, or the nextOffset the last read gave.'),
      limit: z.number().int().min(1).max(1_048_576).optional().describe('At most this many bytes (default 65536).'),
      wait: z
        .number()
        .int()
        .min(0)
        .max(25)
        .optional()
        .describe('Seconds to wait for new output when there is none yet.'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: {
      name: 'command output',
      examples: [{ run: 'command output <id> --offset 0', about: 'Everything it printed' }],
    },
    call: ({ id, ...query }) => ({ path: `${PATH}/${encodeURIComponent(id)}/output`, query }),
    summarize: (s: Slice) =>
      [
        s.skipped ? `(${kb(s.skipped)} before this are no longer kept)` : '',
        s.text || s.note || '(nothing)',
        s.eof
          ? `--- end of output (${kb(s.size)}) ---`
          : `--- next: read_output with offset ${s.nextOffset}${s.text ? '' : ' and wait 25'} ---`,
      ]
        .filter(Boolean)
        .join('\n'),
  }),
  mcpTool({
    name: 'send_input',
    title: 'Type into a command',
    description:
      'Types into a command started with interactive: true (answer its prompt; end a line with \\n). eof closes its stdin.',
    input: z.object({
      id,
      data: z.string().describe('What to type, e.g. "y\\n".'),
      eof: z.boolean().optional().describe('Close its stdin after this.'),
    }),
    annotations: { openWorldHint: false },
    cli: { name: 'command input', examples: [{ run: 'command input <id> --data "y\\n"', about: 'Answer yes' }] },
    call: ({ id, ...body }) => ({ method: 'POST', path: `${PATH}/${encodeURIComponent(id)}/input`, body }),
    summarize: commandSummary,
  }),
  mcpTool({
    name: 'signal_command',
    title: 'Stop a command',
    description:
      'Stops a running command and everything it started: TERM (default), INT (like Ctrl-C) or KILL. A program that ignores TERM is KILLed 5 s later.',
    input: z.object({
      id,
      signal: z
        .enum(['INT', 'TERM', 'KILL', 'HUP'])
        .optional()
        .describe('TERM (default), INT (like Ctrl-C), KILL or HUP.'),
    }),
    annotations: { destructiveHint: true, openWorldHint: false },
    cli: { name: 'command stop', examples: [{ run: 'command stop <id>', about: 'Stop it' }] },
    call: ({ id, signal }) => ({
      method: 'POST',
      path: `${PATH}/${encodeURIComponent(id)}/signal`,
      body: signal ? { signal } : {},
    }),
    summarize: commandSummary,
  }),
  mcpTool({
    name: 'list_commands',
    title: 'Commands',
    description:
      'Commands, the newest first. machine plus state=running finds what is still going after you lost track of it.',
    input: z.object({
      machine: z.string().optional().describe('Only this machine’s commands.'),
      state: z
        .enum(['running', 'exited', 'killed', 'timed_out', 'lost', 'not_started'])
        .optional()
        .describe('Only commands in this state.'),
      limit: z.number().int().min(1).max(100).optional().describe('At most this many (default 50).'),
      cursor: z.string().optional().describe('Where the next page starts: the cursor the last page ended with.'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: {
      name: 'command list',
      examples: [{ run: 'command list --machine <machine> --state running', about: 'What still runs there' }],
    },
    call: (query) => ({ path: PATH, query }),
    summarize: (page: Page) => {
      const cursor = page._links.next && new URL(page._links.next.href).searchParams.get('cursor')
      const lines = page._embedded.commands.map(
        (c) => `${c.id} · ${verdict(c)} · ${c.cmd.length > 60 ? `${c.cmd.slice(0, 60)}…` : c.cmd}`,
      )
      return [
        lines.join('\n') || 'No commands.',
        ...(cursor ? [`More: list_commands with cursor ${cursor}`] : []),
      ].join('\n')
    },
  }),
]
