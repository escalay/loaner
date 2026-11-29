/** Files: read, write and list a machine's files, exactly (bytes over exec, never typed into a shell). */
import { z, type RouteHandler } from '@hono/zod-openapi'
import { linksOf, originOf, pathWith, ProblemError } from '../../kit/index.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import type { Feature } from '../index.js'
import type { Kernel } from '../machines/kernel.js'
import { machineId } from '../machines/tools.js'
import { MAX_FILE_BYTES, routes, TAG } from './routes.js'

/** Expands a leading ~ to $HOME, then runs the rest with the path in $p. */
const withPath = (script: string) => `p="$1"; case "$p" in "~"|"~/"*) p="$HOME\${p#\\~}";; esac; ${script}`
const MAX_ENTRIES = 1000

const run = (kernel: Kernel, script: string, path: string, input?: string | Uint8Array) =>
  kernel.exec('/bin/sh', ['-c', withPath(script), 'sh', path], {
    encoding: 'buffer',
    ...(input === undefined ? {} : { input }),
  })

const fail = (path: string, stderr: Uint8Array, exitCode: number | null) => {
  const message = new TextDecoder().decode(stderr).trim()
  if (exitCode === 21) throw new ProblemError('bad_request', { detail: `${path} is a folder: list_dir reads it.` })
  if (/no such file|not found|cannot access/i.test(message))
    throw new ProblemError('not_found', {
      detail: `No ${path} on this machine: ${message}. list_dir shows what is there.`,
    })
  throw new ProblemError('bad_request', { detail: `${path}: ${message || `failed (exit ${exitCode})`}` })
}

const isText = (bytes: Uint8Array) => {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return !bytes.includes(0)
  } catch {
    return false
  }
}

const TYPES: Record<string, 'file' | 'dir' | 'link'> = {
  'regular file': 'file',
  'regular empty file': 'file',
  directory: 'dir',
  'symbolic link': 'link',
}

const tools: McpTool[] = [
  mcpTool({
    name: 'read_file',
    title: 'Read a file',
    description: `Reads a file from a machine (text, or base64 for binary; the first ${MAX_FILE_BYTES / 1024} KB of a bigger one). ~ is the home folder.`,
    input: z.object({ machine: machineId, path: z.string().describe('e.g. "~/app/main.py".') }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'file read', examples: [{ run: 'file read <machine> --path ~/notes.txt', about: 'Print a file' }] },
    call: ({ machine, path }) => ({ path: `/api/v1/machines/${encodeURIComponent(machine)}/files`, query: { path } }),
    summarize: (f: { path: string; content: string; encoding: string; bytes: number; truncated: boolean }) =>
      f.encoding === 'base64'
        ? `${f.path}: binary, ${f.bytes} bytes (base64):\n${f.content}`
        : `${f.truncated ? `(first ${MAX_FILE_BYTES} bytes of ${f.path})\n` : ''}${f.content}`,
  }),
  mcpTool({
    name: 'write_file',
    title: 'Write a file',
    description:
      'Creates or replaces a file on a machine, making its folders. Use it for any file longer than a line, rather than echo or heredocs.',
    input: z.object({
      machine: machineId,
      path: z.string().describe('e.g. "~/app/main.py".'),
      content: z.string().describe('The whole new content.'),
      encoding: z.enum(['utf8', 'base64']).optional().describe('utf8 (default) or base64 for binary.'),
    }),
    annotations: { openWorldHint: false },
    cli: {
      name: 'file write',
      examples: [{ run: 'file write <machine> --path ~/hello.py --content "print(1)"', about: 'Write a file' }],
    },
    call: ({ machine, path, ...body }) => ({
      method: 'PUT',
      path: `/api/v1/machines/${encodeURIComponent(machine)}/files`,
      query: { path },
      body,
    }),
    summarize: (w: { path: string; bytes: number }) => `Wrote ${w.bytes} bytes to ${w.path}.`,
  }),
  mcpTool({
    name: 'list_dir',
    title: 'List a folder',
    description:
      'Lists a folder on a machine: names, types, sizes and last changes, folders first. Default: the home folder.',
    input: z.object({ machine: machineId, path: z.string().optional().describe('Default "~".') }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'file list', examples: [{ run: 'file list <machine> --path ~', about: 'The home folder' }] },
    call: ({ machine, path }) => ({ path: `/api/v1/machines/${encodeURIComponent(machine)}/dir`, query: { path } }),
    summarize: (d: {
      path: string
      entries: Array<{ name: string; type: string; bytes: number }>
      truncated: boolean
    }) =>
      [
        `${d.path}:`,
        ...d.entries.map(
          (e) => `${e.type === 'dir' ? `${e.name}/` : e.name}${e.type === 'file' ? `  ${e.bytes} B` : ''}`,
        ),
        d.entries.length ? '' : '(empty)',
        d.truncated ? `(first ${MAX_ENTRIES})` : '',
      ]
        .filter(Boolean)
        .join('\n'),
  }),
]

export const feature: Feature = {
  name: 'files',
  tag: { name: TAG, description: 'A machine’s files: read, write and list them.' },
  migrations: [],
  register: async (app, { parts }) => {
    const { machines } = parts
    const base = (id: string) => `/api/v1/machines/${id}`

    const read: RouteHandler<typeof routes.read> = async (c) => {
      const { id } = c.req.valid('param')
      const { path } = c.req.valid('query')
      const kernel = await machines.kernelOf(id)
      const r = await run(
        kernel,
        `[ -d "$p" ] && { echo "is a folder" >&2; exit 21; }; printf '%s\\n' "$p" >&2; head -c ${MAX_FILE_BYTES + 1} -- "$p"`,
        path,
      )
      if (r.exitCode !== 0) fail(path, r.stderr, r.exitCode)
      const full = new TextDecoder().decode(r.stderr).trim().split('\n')[0] ?? path
      const bytes = r.stdout.subarray(0, MAX_FILE_BYTES)
      const text = isText(bytes)
      return c.json(
        {
          path: full,
          content: text ? new TextDecoder().decode(bytes) : Buffer.from(bytes).toString('base64'),
          encoding: text ? ('utf8' as const) : ('base64' as const),
          bytes: bytes.length,
          truncated: r.stdout.length > MAX_FILE_BYTES,
          _links: linksOf(originOf(c), {
            self: pathWith(`${base(id)}/files`, { path: full }),
            dir: pathWith(`${base(id)}/dir`, { path: full.replace(/\/[^/]*$/, '') || '/' }),
            machine: base(id),
          }),
        },
        200,
      )
    }

    const write: RouteHandler<typeof routes.write> = async (c) => {
      const { id } = c.req.valid('param')
      const { path } = c.req.valid('query')
      const { content, encoding = 'utf8' } = c.req.valid('json')
      const bytes =
        encoding === 'base64' ? new Uint8Array(Buffer.from(content, 'base64')) : new TextEncoder().encode(content)
      const kernel = await machines.kernelOf(id)
      const r = await run(kernel, 'mkdir -p -- "$(dirname -- "$p")" && cat > "$p" && printf %s "$p"', path, bytes)
      if (r.exitCode !== 0) fail(path, r.stderr, r.exitCode)
      const full = new TextDecoder().decode(r.stdout)
      return c.json(
        {
          path: full,
          bytes: bytes.length,
          _links: linksOf(originOf(c), { self: pathWith(`${base(id)}/files`, { path: full }), machine: base(id) }),
        },
        200,
      )
    }

    const dir: RouteHandler<typeof routes.dir> = async (c) => {
      const { id } = c.req.valid('param')
      const { path } = c.req.valid('query')
      const kernel = await machines.kernelOf(id)
      const script = `cd -- "$p" || exit 2; pwd >&2; for f in * .[!.]* ..?*; do { [ -e "$f" ] || [ -L "$f" ]; } && stat -c '%F|%s|%Y|%n' -- "$f"; done | head -n ${MAX_ENTRIES + 1}`
      const r = await run(kernel, script, path)
      if (r.exitCode !== 0) fail(path, r.stderr, r.exitCode)
      const full = new TextDecoder().decode(r.stderr).trim().split('\n').at(-1) ?? path
      const lines = new TextDecoder().decode(r.stdout).split('\n').filter(Boolean)
      const entries = lines.slice(0, MAX_ENTRIES).map((line) => {
        const [type = '', bytes = '0', modified = '0', ...name] = line.split('|')
        return {
          name: name.join('|'),
          type: TYPES[type] ?? ('other' as const),
          bytes: Number(bytes),
          modifiedAt: new Date(Number(modified) * 1000).toISOString(),
        }
      })
      entries.sort((a, b) => Number(b.type === 'dir') - Number(a.type === 'dir') || a.name.localeCompare(b.name))
      return c.json(
        {
          path: full,
          entries,
          truncated: lines.length > MAX_ENTRIES,
          _links: linksOf(originOf(c), { self: pathWith(`${base(id)}/dir`, { path: full }), machine: base(id) }),
        },
        200,
      )
    }

    app.openapi(routes.read, read)
    app.openapi(routes.write, write)
    app.openapi(routes.dir, dir)
  },
  tools,
  samples: async (request) => {
    const { id: machine } = (await (
      await request('/api/v1/machines', {
        method: 'POST',
        body: JSON.stringify({ name: 'files sample', memoryMiB: 256 }),
      })
    ).json()) as { id: string }
    await request(`/api/v1/machines/${machine}/files?path=${encodeURIComponent('~/hello.txt')}`, {
      method: 'PUT',
      body: JSON.stringify({ content: 'hello\n' }),
    })
    return {
      read_file: { machine, path: '~/hello.txt' },
      write_file: { machine, path: '~/notes/a.txt', content: 'a note\n' },
      list_dir: { machine },
    }
  },
}
