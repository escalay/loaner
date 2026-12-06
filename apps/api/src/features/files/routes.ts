/** The files routes as OpenAPI contracts: read, write and list a machine's files. */
import { createRoute, z } from '@hono/zod-openapi'
import { HAL_JSON, LinksSchema, problemResponses } from '../../kit/index.js'
import { id as machineParam, PATH as MACHINES } from '../machines/routes.js'

export const TAG = 'Files'
export const MAX_FILE_BYTES = 1024 * 1024
export const MAX_BATCH_FILES = 100
export const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024
export const MAX_MATCHES = 500

const path = z
  .string()
  .min(1)
  .max(4096)
  .openapi({ description: 'A path on the machine; ~ is the home folder (/home/user).', example: '~/app/main.py' })
const folder = path.openapi({
  description: 'A folder on the machine; ~ is the home folder (/home/user).',
  example: '~/app',
})

export const FileSchema = z
  .object({
    path: z.string().openapi({ description: 'The full path.' }),
    content: z.string(),
    encoding: z.enum(['utf8', 'base64']).openapi({ description: '`utf8` text, or `base64` for a binary file.' }),
    bytes: z.number().int(),
    truncated: z.boolean().openapi({
      description: `True when the file is bigger than ${MAX_FILE_BYTES} bytes and only its start is here.`,
    }),
    startLine: z.number().int().optional().openapi({ description: 'With `lines`: the first line’s number.' }),
    totalLines: z.number().int().optional().openapi({ description: 'With `lines`: how many lines the file has.' }),
    etag: z.string().openapi({
      description:
        'The whole file’s SHA-256: send it as `If-Match` with an edit to refuse it if the file changed since.',
    }),
    _links: LinksSchema,
  })
  .openapi('File', { description: 'A file’s content.' })

export const EntrySchema = z.object({
  name: z.string(),
  type: z.enum(['file', 'dir', 'link', 'other']),
  bytes: z.number().int(),
  modifiedAt: z.string(),
})
export const DirSchema = z
  .object({ path: z.string(), entries: z.array(EntrySchema), truncated: z.boolean(), _links: LinksSchema })
  .openapi('Dir', { description: 'What a folder holds, folders first.' })

const WriteSchema = z
  .object({
    content: z.string().max(14_000_000),
    encoding: z
      .enum(['utf8', 'base64'])
      .optional()
      .openapi({ description: 'How `content` is written (default utf8).' }),
  })
  .openapi('FileWrite', { description: 'A file’s new content; folders are made as needed.' })

const ReplaceSchema = z.object({
  oldText: z
    .string()
    .min(1)
    .openapi({ description: 'The exact text to replace, whitespace and all; it must be in the file once.' }),
  newText: z.string().openapi({ description: 'What goes in its place (empty deletes it).' }),
  replaceAll: z
    .boolean()
    .optional()
    .openapi({ description: 'Replace every match instead of asking for a unique one.' }),
})
const EditSchema = z
  .union([
    z.object({ edits: z.array(ReplaceSchema).min(1).max(50) }),
    z.object({
      insertAfterLine: z
        .number()
        .int()
        .min(0)
        .openapi({ description: '0 puts it first; the last line’s number puts it last.' }),
      text: z.string(),
    }),
  ])
  .openapi('FileEdit', {
    description:
      '`edits`: replacements applied in order, all or none. Or `insertAfterLine` with `text`. Text files up to 1 MiB.',
  })
const EditedSchema = z
  .object({
    ok: z.literal(true).openapi({
      description: 'Every edit applied and the file is saved (a failed edit is a problem, never ok: false).',
    }),
    applied: z.number().int().openapi({ description: 'How many of your edits applied: all of them.' }),
    replacements: z
      .number()
      .int()
      .openapi({ description: 'How many places changed (more than `applied` when an edit had `replaceAll`).' }),
    path: z.string(),
    bytes: z.number().int(),
    etag: z.string(),
    snippets: z
      .array(z.object({ startLine: z.number().int(), text: z.string() }))
      .openapi({ description: 'The lines around each change, as they are now.' }),
    _links: LinksSchema,
  })
  .openapi('FileEdited', { description: 'The file after the edit, and the lines around each change.' })

const SearchSchema = z
  .object({
    path: z.string(),
    matches: z
      .array(z.object({ path: z.string(), line: z.number().int(), text: z.string() }))
      .optional()
      .openapi({ description: 'With `pattern`: each matching line.' }),
    files: z
      .array(z.string())
      .optional()
      .openapi({ description: 'Without `pattern`: files whose names match `glob`.' }),
    truncated: z.boolean(),
    _links: LinksSchema,
  })
  .openapi('SearchResult', { description: 'Matching lines, or matching file names.' })

const BatchSchema = z
  .object({
    files: z
      .array(
        z.object({
          path,
          content: z.string(),
          encoding: z.enum(['utf8', 'base64']).optional(),
        }),
      )
      .min(1)
      .max(MAX_BATCH_FILES),
  })
  .openapi('FileBatch', { description: `Up to ${MAX_BATCH_FILES} files to write at once, folders made as needed.` })
const BatchResultSchema = z
  .object({
    written: z.array(
      z.object({
        path: z.string(),
        bytes: z.number().int().optional(),
        problem: z.object({ code: z.string(), detail: z.string().optional() }).optional(),
      }),
    ),
    ok: z.number().int(),
    failed: z.number().int(),
    _links: LinksSchema,
  })
  .openapi('FileBatchResult', { description: 'Each file: where it went, or why it didn’t.' })

const ok = <Schema extends z.ZodTypeAny>(description: string, schema: Schema) => ({
  content: { [HAL_JSON]: { schema } },
  description,
})

export const routes = {
  read: createRoute({
    method: 'get',
    path: `${MACHINES}/{id}/files`,
    operationId: 'readFile',
    tags: [TAG],
    summary: 'Read a file',
    description: `A file’s content: text as is, a binary file as base64, the first ${MAX_FILE_BYTES} bytes of a bigger one. \`lines=40-80\` gives just those lines (with \`totalLines\`), for a big file. The \`etag\` (also the ETag header) is for \`If-Match\` on an edit.`,
    request: {
      params: z.object({ id: machineParam }),
      query: z.object({
        path,
        lines: z
          .string()
          .regex(/^\d+-\d*$/, 'lines is first-last, e.g. 40-80 (or 40- to the end)')
          .optional()
          .openapi({ description: 'Only these lines, numbered from 1: `40-80`, or `40-` to the end.' }),
      }),
    },
    responses: { 200: ok('The file.', FileSchema), ...problemResponses(400, 401, 404, 410) },
  }),
  edit: createRoute({
    method: 'patch',
    path: `${MACHINES}/{id}/files`,
    operationId: 'editFile',
    tags: [TAG],
    summary: 'Edit a file',
    description:
      'Changes part of a text file without sending all of it: replace exact text (`edits`, applied in order, all or none), or insert after a line. Text that isn’t there, or is there more than once, is a 422 saying which. `If-Match` with the `etag` a read gave refuses the edit (409) if the file changed since. Answers the lines around each change.',
    request: {
      params: z.object({ id: machineParam }),
      query: z.object({ path }),
      headers: z.object({
        'if-match': z
          .string()
          .optional()
          .openapi({ description: 'The `etag` from a read: refuse if the file changed.' }),
      }),
      body: { required: true, content: { 'application/json': { schema: EditSchema } } },
    },
    responses: { 200: ok('The file after the edit.', EditedSchema), ...problemResponses(400, 401, 404, 409, 410, 422) },
  }),
  search: createRoute({
    method: 'get',
    path: `${MACHINES}/{id}/search`,
    operationId: 'searchFiles',
    tags: [TAG],
    summary: 'Search files',
    description: `Finds lines matching \`pattern\` (an extended regular expression) in the files under \`path\`, or, without a pattern, the files whose names match \`glob\`. Skips .git and node_modules unless \`all\`. At most ${MAX_MATCHES} results.`,
    request: {
      params: z.object({ id: machineParam }),
      query: z.object({
        path: folder.default('~'),
        pattern: z
          .string()
          .min(1)
          .max(500)
          .optional()
          .openapi({ description: 'What to find in the files, e.g. `def login`.', example: 'print' }),
        glob: z.string().min(1).max(200).optional().openapi({
          description: 'Only files named like this, e.g. `*.py` (a `/` in it matches the path).',
          example: '*.py',
        }),
        ignoreCase: z.coerce.boolean().optional().openapi({ description: 'Match the pattern in any case.' }),
        all: z.coerce.boolean().optional().openapi({ description: 'Also look in .git and node_modules.' }),
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(MAX_MATCHES)
          .optional()
          .openapi({ description: 'At most this many (default 100).' }),
      }),
    },
    responses: { 200: ok('What matched.', SearchSchema), ...problemResponses(400, 401, 404, 410) },
  }),
  batch: createRoute({
    method: 'post',
    path: `${MACHINES}/{id}/files/batch`,
    operationId: 'writeFiles',
    tags: [TAG],
    summary: 'Write many files',
    description: `Writes up to ${MAX_BATCH_FILES} files in one call (a project’s files, a config set), each on its own: one that fails doesn’t stop the rest.`,
    request: {
      params: z.object({ id: machineParam }),
      body: { required: true, content: { 'application/json': { schema: BatchSchema } } },
    },
    responses: { 200: ok('Each file.', BatchResultSchema), ...problemResponses(400, 401, 404, 410) },
  }),
  putArchive: createRoute({
    method: 'put',
    path: `${MACHINES}/{id}/archive`,
    operationId: 'putArchive',
    tags: [TAG],
    summary: 'Unpack an archive',
    description: `Unpacks a tar or tar.gz body (up to ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB) into the folder \`path\`, making it as needed: a whole project in one request.`,
    request: {
      params: z.object({ id: machineParam }),
      query: z.object({ path: folder }),
      body: {
        required: true,
        content: {
          'application/x-tar': { schema: z.string().openapi({ format: 'binary' }) },
          'application/gzip': { schema: z.string().openapi({ format: 'binary' }) },
        },
      },
    },
    responses: {
      200: ok(
        'Where it went.',
        z
          .object({ path: z.string(), bytes: z.number().int(), entries: z.number().int(), _links: LinksSchema })
          .openapi('ArchiveUnpacked', { description: 'The folder, the archive’s size and how many entries it held.' }),
      ),
      ...problemResponses(400, 401, 404, 410, 413),
    },
  }),
  copy: createRoute({
    method: 'post',
    path: `${MACHINES}/{id}/copy`,
    operationId: 'copyFiles',
    tags: [TAG],
    summary: 'Copy from another machine',
    description: `Copies a file or folder from another of your machines (\`from\`) to this one, server to server: build on one machine, run on another, with nothing going through you or out to the internet. Up to ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB packed. A folder merges into \`dest\`; a file replaces it.`,
    request: {
      params: z.object({ id: machineParam }),
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z
              .object({
                from: z.string().openapi({
                  description: 'The machine to copy from: its id (mch_…) or its name.',
                  example: 'build-box',
                }),
                path: path.openapi({ description: 'The file or folder there.', example: '~/app' }),
                dest: path.optional().openapi({
                  description: 'Where it goes on this machine (default: the same path).',
                  example: '~/copied',
                }),
              })
              .openapi('CopyInput', { description: 'What to copy, from which machine, and where it goes.' }),
          },
        },
      },
    },
    responses: {
      200: ok(
        'Where it went.',
        z
          .object({
            from: z.string(),
            path: z.string().openapi({ description: 'The full path it came from.' }),
            dest: z.string().openapi({ description: 'The full path it went to.' }),
            bytes: z.number().int().openapi({ description: 'Its size packed (tar.gz).' }),
            entries: z.number().int().openapi({ description: 'Files and folders copied.' }),
            _links: LinksSchema,
          })
          .openapi('FilesCopied', { description: 'What was copied, from where to where.' }),
      ),
      ...problemResponses(400, 401, 404, 410, 413),
    },
  }),
  getArchive: createRoute({
    method: 'get',
    path: `${MACHINES}/{id}/archive`,
    operationId: 'getArchive',
    tags: [TAG],
    summary: 'Download a folder',
    description: 'A folder (or file) as a tar.gz: build output, results, a whole project.',
    request: { params: z.object({ id: machineParam }), query: z.object({ path: folder }) },
    responses: {
      200: {
        description: 'The tar.gz.',
        content: { 'application/gzip': { schema: z.string().openapi({ format: 'binary' }) } },
      },
      ...problemResponses(400, 401, 404, 410),
    },
  }),
  write: createRoute({
    method: 'put',
    path: `${MACHINES}/{id}/files`,
    operationId: 'writeFile',
    tags: [TAG],
    summary: 'Write a file',
    description: 'Creates or replaces a file, making its folders as needed. Owned by "user".',
    request: {
      params: z.object({ id: machineParam }),
      query: z.object({ path }),
      body: { required: true, content: { 'application/json': { schema: WriteSchema } } },
    },
    responses: {
      200: ok(
        'What was written.',
        z
          .object({ path: z.string(), bytes: z.number().int(), _links: LinksSchema })
          .openapi('FileWritten', { description: 'Where the file was written, and its size.' }),
      ),
      ...problemResponses(400, 401, 404, 410),
    },
  }),
  dir: createRoute({
    method: 'get',
    path: `${MACHINES}/{id}/dir`,
    operationId: 'listDir',
    tags: [TAG],
    summary: 'List a folder',
    description: 'What a folder holds (hidden files too): name, type, size and last change, folders first.',
    request: { params: z.object({ id: machineParam }), query: z.object({ path: folder.default('~') }) },
    responses: { 200: ok('The folder.', DirSchema), ...problemResponses(400, 401, 404, 410) },
  }),
}
