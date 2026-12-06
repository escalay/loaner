/** The files routes as MCP tools: thin calls to the routes, with line numbers wherever an agent reads code. */
import { z } from '@hono/zod-openapi'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { machineId } from '../machines/tools.js'
import { numbered } from './edit.js'
import { MAX_ENTRIES } from './handlers.js'
import { MAX_BATCH_FILES, MAX_FILE_BYTES } from './routes.js'

const at = (machine: string) => `/api/v1/machines/${encodeURIComponent(machine)}`
const filePath = z.string().describe('e.g. "~/app/main.py"; ~ is the home folder.')

type File = {
  path: string
  content: string
  encoding: string
  bytes: number
  truncated: boolean
  startLine?: number
  totalLines?: number
  etag: string
}

export const filesTools: McpTool[] = [
  mcpTool({
    name: 'read_file',
    title: 'Read a file',
    description: `Reads a file from a machine, with line numbers (text), or base64 for a binary one; the first ${MAX_FILE_BYTES / 1024} KB of a bigger one. lines ("40-80") reads part of a long file. Read before edit_file so your oldText matches exactly.`,
    input: z.object({
      machine: machineId,
      path: filePath,
      lines: z.string().optional().describe('Only these lines: "40-80", or "40-" to the end.'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'file read', examples: [{ run: 'file read <machine> --path ~/notes.txt', about: 'Print a file' }] },
    call: ({ machine, path, lines }) => ({ path: `${at(machine)}/files`, query: { path, lines } }),
    summarize: (f: File) =>
      f.encoding === 'base64'
        ? `${f.path}: binary, ${f.bytes} bytes (base64):\n${f.content}`
        : [
            f.totalLines !== undefined
              ? `${f.path}, lines ${f.startLine}–${(f.startLine ?? 1) + Math.max(0, f.content.split('\n').length - 2)} of ${f.totalLines}:`
              : `${f.path}:`,
            numbered(f.content.replace(/\n$/, ''), f.startLine ?? 1),
            f.truncated ? `(only the first ${MAX_FILE_BYTES} bytes: read more with lines)` : '',
          ]
            .filter(Boolean)
            .join('\n'),
  }),
  mcpTool({
    name: 'edit_file',
    title: 'Edit a file',
    description:
      'Changes part of a text file: replaces oldText, which must appear exactly once (whitespace and all; replaceAll for every one), with newText. Several edits apply in order, all or none. Or insertAfterLine with text. Answers the changed lines, numbered. Prefer it to write_file for any change to an existing file.',
    input: z.object({
      machine: machineId,
      path: filePath,
      oldText: z
        .string()
        .optional()
        .describe('The exact text to replace, copied from read_file (without line numbers).'),
      newText: z.string().optional().describe('What goes in its place; empty deletes it.'),
      replaceAll: z.boolean().optional().describe('Replace every match instead of one.'),
      edits: z
        .array(z.object({ oldText: z.string(), newText: z.string(), replaceAll: z.boolean().optional() }))
        .optional()
        .describe('Several replacements at once, in order (instead of oldText/newText).'),
      insertAfterLine: z.number().int().min(0).optional().describe('Insert text after this line (0 = at the top).'),
      text: z.string().optional().describe('With insertAfterLine: the lines to insert.'),
    }),
    annotations: { openWorldHint: false, idempotentHint: false },
    cli: {
      name: 'file edit',
      examples: [
        {
          run: 'file edit <machine> --path ~/app.py --old-text "debug = True" --new-text "debug = False"',
          about: 'Replace one line',
        },
      ],
    },
    call: ({ machine, path, oldText, newText, replaceAll, edits, insertAfterLine, text }) => ({
      method: 'PATCH',
      path: `${at(machine)}/files`,
      query: { path },
      body:
        insertAfterLine !== undefined
          ? { insertAfterLine, text: text ?? '' }
          : {
              edits: edits ?? [
                { oldText: oldText ?? '', newText: newText ?? '', ...(replaceAll ? { replaceAll } : {}) },
              ],
            },
    }),
    summarize: (r: {
      applied: number
      replacements: number
      path: string
      bytes: number
      snippets: { startLine: number; text: string }[]
    }) =>
      [
        `Done: ${r.applied} edit${r.applied === 1 ? '' : 's'} applied (${r.replacements} place${r.replacements === 1 ? '' : 's'} changed), ${r.path} saved (${r.bytes} bytes). Now:`,
        ...r.snippets.map((s) => numbered(s.text, s.startLine)),
      ].join('\n…\n'),
  }),
  mcpTool({
    name: 'search_files',
    title: 'Search files',
    description:
      'Finds lines matching pattern (a regular expression) in the files under path, with file and line number; or, with only glob, the files named like it ("*.py"). Skips .git and node_modules unless all. Faster and tidier than grep through run_command.',
    input: z.object({
      machine: machineId,
      path: z.string().optional().describe('Where to look (default "~").'),
      pattern: z.string().optional().describe('What to find, e.g. "def login|class User".'),
      glob: z.string().optional().describe('Only these files, e.g. "*.ts".'),
      ignoreCase: z.boolean().optional().describe('Match in any case.'),
      all: z.boolean().optional().describe('Also look in .git and node_modules.'),
      limit: z.number().int().min(1).max(500).optional().describe('At most this many (default 100).'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: {
      name: 'file search',
      examples: [{ run: 'file search <machine> --pattern "TODO" --glob "*.py"', about: 'TODOs in Python files' }],
    },
    call: ({ machine, ...query }) => ({ path: `${at(machine)}/search`, query }),
    summarize: (r: {
      path: string
      matches?: { path: string; line: number; text: string }[]
      files?: string[]
      truncated: boolean
    }) =>
      [
        ...(r.matches
          ? r.matches.length
            ? r.matches.map((m) => `${m.path}:${m.line}: ${m.text}`)
            : [`Nothing matches under ${r.path}.`]
          : (r.files ?? []).length
            ? (r.files ?? [])
            : [`No files match under ${r.path}.`]),
        r.truncated ? '(more: narrow it, or raise limit)' : '',
      ]
        .filter(Boolean)
        .join('\n'),
  }),
  mcpTool({
    name: 'write_file',
    title: 'Write a file',
    description:
      'Creates or replaces a whole file on a machine, making its folders. Use it for new files, rather than echo or heredocs; edit_file changes part of one.',
    input: z.object({
      machine: machineId,
      path: filePath,
      content: z.string().describe('The whole new content.'),
      encoding: z.enum(['utf8', 'base64']).optional().describe('utf8 (default) or base64 for binary.'),
    }),
    annotations: { openWorldHint: false },
    cli: {
      name: 'file write',
      examples: [{ run: 'file write <machine> --path ~/hello.py --content "print(1)"', about: 'Write a file' }],
    },
    call: ({ machine, path, ...body }) => ({ method: 'PUT', path: `${at(machine)}/files`, query: { path }, body }),
    summarize: (w: { path: string; bytes: number }) => `Wrote ${w.bytes} bytes to ${w.path}.`,
  }),
  mcpTool({
    name: 'write_files',
    title: 'Write many files',
    description: `Writes up to ${MAX_BATCH_FILES} files at once (a small project, a set of configs), making folders. Each file works or fails on its own.`,
    input: z.object({
      machine: machineId,
      files: z
        .array(z.object({ path: z.string(), content: z.string(), encoding: z.enum(['utf8', 'base64']).optional() }))
        .min(1)
        .max(MAX_BATCH_FILES)
        .describe('Each file: path and its whole content.'),
    }),
    annotations: { openWorldHint: false },
    cli: {
      name: 'file write-many',
      examples: [
        { run: 'file write-many <machine> --input files.json', about: 'Write the files listed in files.json' },
      ],
    },
    call: ({ machine, files }) => ({ method: 'POST', path: `${at(machine)}/files/batch`, body: { files } }),
    summarize: (r: {
      written: { path: string; bytes?: number; problem?: { detail?: string; code: string } }[]
      failed: number
    }) =>
      [
        `Wrote ${r.written.length - r.failed} of ${r.written.length} files:`,
        ...r.written.map((f) =>
          f.problem ? `✗ ${f.path}: ${f.problem.detail ?? f.problem.code}` : `${f.path} (${f.bytes} B)`,
        ),
      ].join('\n'),
  }),
  mcpTool({
    name: 'copy_files',
    title: 'Copy files between machines',
    description:
      'Copies a file or folder from one of your machines to another, server to server: build on a container (native speed), run on a wasm machine (its own kernel, FUSE), or the reverse. Nothing passes through you, and nothing is shared publicly. Up to 50 MB packed. A folder merges into dest; a file replaces it. Check list_runtimes first when the files are programs: a binary runs only on the arch it was built for.',
    input: z.object({
      machine: machineId.describe('The machine to copy to: its id (mch_…) or its name.'),
      from: z.string().describe('The machine to copy from: its id (mch_…) or its name.'),
      path: z.string().describe('The file or folder on `from`, e.g. "~/app/target/release/tool".'),
      dest: z.string().optional().describe('Where it goes on `machine` (default: the same path).'),
    }),
    annotations: { openWorldHint: false },
    cli: {
      name: 'file copy',
      examples: [
        {
          run: 'file copy <machine> --from <other> --path ~/build/out --dest ~/out',
          about: 'Copy a build from one machine to another',
        },
      ],
    },
    call: ({ machine, ...body }) => ({ method: 'POST', path: `${at(machine)}/copy`, body }),
    summarize: (r: { from: string; path: string; dest: string; bytes: number; entries: number }) =>
      `Copied ${r.entries} ${r.entries === 1 ? 'entry' : 'entries'} (${(r.bytes / 1024 / 1024).toFixed(1)} MB packed) from ${r.from}:${r.path} to ${r.dest}.`,
  }),
  mcpTool({
    name: 'list_dir',
    title: 'List a folder',
    description:
      'Lists a folder on a machine: names, types, sizes and last changes, folders first. Default: the home folder.',
    input: z.object({ machine: machineId, path: z.string().optional().describe('Default "~".') }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'file list', examples: [{ run: 'file list <machine> --path ~', about: 'The home folder' }] },
    call: ({ machine, path }) => ({ path: `${at(machine)}/dir`, query: { path } }),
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
