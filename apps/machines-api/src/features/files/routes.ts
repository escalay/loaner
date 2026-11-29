/** The files routes as OpenAPI contracts: read, write and list a machine's files. */
import { createRoute, z } from '@hono/zod-openapi'
import { HAL_JSON, LinksSchema, problemResponses } from '../../kit/index.js'
import { id as machineParam, PATH as MACHINES } from '../machines/routes.js'

export const TAG = 'Files'
export const MAX_FILE_BYTES = 1024 * 1024

const path = z
  .string()
  .min(1)
  .max(4096)
  .openapi({ description: 'A path on the machine; ~ is the home folder (/home/user).', example: '~/app/main.py' })

export const FileSchema = z
  .object({
    path: z.string().openapi({ description: 'The full path.' }),
    content: z.string(),
    encoding: z.enum(['utf8', 'base64']).openapi({ description: '`utf8` text, or `base64` for a binary file.' }),
    bytes: z.number().int(),
    truncated: z.boolean().openapi({
      description: `True when the file is bigger than ${MAX_FILE_BYTES} bytes and only its start is here.`,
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
    description: `A file’s content: text as is, a binary file as base64, the first ${MAX_FILE_BYTES} bytes of a bigger one.`,
    request: { params: z.object({ id: machineParam }), query: z.object({ path }) },
    responses: { 200: ok('The file.', FileSchema), ...problemResponses(400, 401, 404, 410) },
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
    request: { params: z.object({ id: machineParam }), query: z.object({ path: path.default('~') }) },
    responses: { 200: ok('The folder.', DirSchema), ...problemResponses(400, 401, 404, 410) },
  }),
}
