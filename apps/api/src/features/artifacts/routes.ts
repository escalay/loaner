/** The artifacts routes as OpenAPI contracts. */
import { createRoute, z } from '@hono/zod-openapi'
import { cursorQuery, HAL_JSON, limitQuery, LinksSchema, pageSchema, problemResponses } from '../../kit/index.js'
import { isShareName } from '../ports/share.js'
import { TOPICS } from './guide.js'
import { INDEX, MAX_FILE_BYTES, MAX_FILES, MAX_VERSION_BYTES } from './files.js'

export const PATH = '/api/v1/artifacts'
/** Beside the artifacts, not under them, where it would take a name. */
export const GUIDE_PATH = '/api/v1/artifact-guide'
export const TAG = 'Artifacts'
const MIB = 1024 * 1024

const FileSchema = z.object({
  path: z.string().openapi({ example: INDEX }),
  bytes: z.number().int(),
  type: z.string().openapi({ description: 'The content type it is served as, from its extension.' }),
  sha256: z.string(),
})

export const ArtifactSchema = z
  .object({
    name: z.string().openapi({ description: 'Its name, in its URL and in every call about it.' }),
    title: z.string(),
    url: z.string().openapi({ description: 'Anyone with it can open the artifact: share it as you would a password.' }),
    version: z
      .number()
      .int()
      .openapi({ description: 'The version its URL serves: send it as baseVersion to change it.' }),
    createdAt: z.string(),
    updatedAt: z.string(),
    _links: LinksSchema,
  })
  .openapi('Artifact', { description: 'A page, or a small site of files, at a URL of its own.' })

export const PublishedSchema = ArtifactSchema.extend({
  files: z.array(FileSchema),
  warnings: z.array(z.string()).openapi({
    description: 'What would quietly go wrong once it is open: something blocked, a file it names that is missing.',
  }),
}).openapi('PublishedArtifact', { description: 'An artifact with the files of its live version.' })

export const EditedSchema = PublishedSchema.extend({
  snippets: z
    .array(z.object({ startLine: z.number().int(), text: z.string() }))
    .openapi({ description: 'The lines around each change, as they are now.' }),
}).openapi('EditedArtifact', { description: 'An artifact after an edit, with the lines that changed.' })

const VersionSchema = z
  .object({
    version: z.number().int(),
    live: z.boolean(),
    label: z.string().nullable(),
    publishedBy: z.string().nullable(),
    files: z.number().int().openapi({ description: 'How many files it holds.' }),
    bytes: z.number().int(),
    createdAt: z.string(),
  })
  .openapi('ArtifactVersion', { description: 'One published version.' })

const name = z
  .string()
  .refine((value) => isShareName(value), '3 to 40 lowercase letters, digits and dashes, one of 24 or more with a dash')
  .openapi({
    description: 'A name you choose for its URL. People can guess it: leave it out for a random one.',
    example: 'team-lunch',
  })
const title = z.string().trim().min(1).max(200).openapi({ description: 'Default: the page’s own <title>.' })
const label = z.string().trim().min(1).max(200).openapi({ description: 'What changed, for the list of versions.' })
const baseVersion = z.number().int().min(1).openapi({
  description: 'The version you changed: refused (409) when a newer one is live, so nobody’s change is lost.',
})
const file = z
  .object({
    path: z.string().min(1).max(300).openapi({ description: 'Where it is served, e.g. index.html or css/site.css.' }),
    content: z.string().openapi({ description: 'Its text, or its bytes as base64.' }),
    encoding: z.enum(['utf8', 'base64']).optional().openapi({ description: 'utf8 unless it says base64.' }),
  })
  .openapi('ArtifactFileInput', { description: 'One file of an artifact.' })
const files = z.array(file).max(MAX_FILES)
const LIMITS = `At most ${MAX_FILES} files, ${MAX_FILE_BYTES / MIB} MiB each and ${MAX_VERSION_BYTES / MIB} MiB together.`

const params = z.object({ name: z.string().min(1).max(40).openapi({ description: 'The artifact’s name.' }) })
const ok = <Schema extends z.ZodTypeAny>(description: string, schema: Schema) => ({
  content: { [HAL_JSON]: { schema } },
  description,
})
const body = <Schema extends z.ZodTypeAny>(schema: Schema) => ({
  required: true,
  content: { 'application/json': { schema } },
})

export const routes = {
  guide: createRoute({
    method: 'get',
    path: GUIDE_PATH,
    operationId: 'getArtifactGuide',
    tags: [TAG],
    summary: 'How to make a good artifact',
    description:
      'One topic of the guide: publishing, design and the theme, charts, diagrams, or a whole page to start from. With no topic, where to start and the list of topics.',
    request: {
      query: z.object({
        topic: z.enum(TOPICS).optional().openapi({ description: 'The topic to read.', example: 'design' }),
      }),
    },
    responses: {
      200: ok(
        'The topic.',
        z
          .object({
            topic: z.enum(TOPICS).nullable(),
            text: z.string().openapi({ description: 'Markdown, or the HTML of a starter page.' }),
            topics: z.array(z.object({ topic: z.enum(TOPICS), about: z.string() })),
            _links: LinksSchema,
          })
          .openapi('ArtifactGuide', { description: 'One topic of the guide to artifacts.' }),
      ),
      ...problemResponses(400, 401),
    },
  }),
  create: createRoute({
    method: 'post',
    path: PATH,
    operationId: 'createArtifact',
    tags: [TAG],
    summary: 'Publish a new artifact',
    description: `Puts a page online at once, at a URL of its own: no machine, no build. Its files hold an \`${INDEX}\`, and may hold styles, scripts, images and data it loads by relative path. ${LIMITS}`,
    request: {
      body: body(
        z
          .object({ name: name.optional(), title: title.optional(), label: label.optional(), files: files.min(1) })
          .openapi('ArtifactInput', { description: 'A new artifact.' }),
      ),
    },
    responses: { 201: ok('Published.', PublishedSchema), ...problemResponses(400, 401, 409, 413) },
  }),
  list: createRoute({
    method: 'get',
    path: PATH,
    operationId: 'listArtifacts',
    tags: [TAG],
    summary: 'Artifacts',
    description: 'Your artifacts, the newest first.',
    request: { query: z.object({ limit: limitQuery({ fallback: 50, max: 100 }), cursor: cursorQuery }) },
    responses: {
      200: ok(
        'A page of artifacts.',
        pageSchema('ArtifactPage', 'artifacts', ArtifactSchema, 'Artifacts, the newest first.'),
      ),
      ...problemResponses(400, 401),
    },
  }),
  get: createRoute({
    method: 'get',
    path: `${PATH}/{name}`,
    operationId: 'getArtifact',
    tags: [TAG],
    summary: 'An artifact',
    description: 'Its URL, its live version and that version’s files, without their content.',
    request: { params },
    responses: { 200: ok('The artifact.', PublishedSchema), ...problemResponses(401, 404) },
  }),
  publish: createRoute({
    method: 'post',
    path: `${PATH}/{name}/versions`,
    operationId: 'publishArtifactVersion',
    tags: [TAG],
    summary: 'Publish a new version',
    description: `Sends the files that changed; the others stay, unless \`replace\` is true. Its URL serves the new version at once. ${LIMITS}`,
    request: {
      params,
      body: body(
        z
          .object({
            baseVersion,
            files,
            remove: z.array(z.string()).max(MAX_FILES).optional().openapi({ description: 'Paths to drop.' }),
            replace: z.boolean().optional().openapi({ description: 'Keep only the files sent here.' }),
            title: title.optional(),
            label: label.optional(),
          })
          .openapi('ArtifactVersionInput', { description: 'What the next version changes.' }),
      ),
    },
    responses: { 201: ok('Published.', PublishedSchema), ...problemResponses(400, 401, 404, 409, 413) },
  }),
  versions: createRoute({
    method: 'get',
    path: `${PATH}/{name}/versions`,
    operationId: 'listArtifactVersions',
    tags: [TAG],
    summary: 'An artifact’s versions',
    description: 'Every version kept, the newest first.',
    request: { params },
    responses: {
      200: ok(
        'Its versions.',
        z
          .object({ count: z.number().int(), versions: z.array(VersionSchema), _links: LinksSchema })
          .openapi('ArtifactVersions', { description: 'An artifact’s versions.' }),
      ),
      ...problemResponses(401, 404),
    },
  }),
  edit: createRoute({
    method: 'post',
    path: `${PATH}/{name}/edits`,
    operationId: 'editArtifact',
    tags: [TAG],
    summary: 'Change text in a file',
    description:
      'Replaces exact pieces of text in one file and publishes the result as one new version: every edit applies, or none does. For a small change, without sending the whole file.',
    request: {
      params,
      body: body(
        z
          .object({
            baseVersion,
            path: z
              .string()
              .optional()
              .openapi({ description: `The file to change (${INDEX} by default).` }),
            edits: z
              .array(z.object({ oldText: z.string().min(1), newText: z.string(), replaceAll: z.boolean().optional() }))
              .min(1)
              .max(64)
              .openapi({ description: 'Applied in order. Each oldText must be in the file once, or set replaceAll.' }),
            label: label.optional(),
          })
          .openapi('ArtifactEdits', { description: 'Text to replace in one file.' }),
      ),
    },
    responses: { 201: ok('Published.', EditedSchema), ...problemResponses(400, 401, 404, 409, 413, 422) },
  }),
  read: createRoute({
    method: 'get',
    path: `${PATH}/{name}/file`,
    operationId: 'readArtifactFile',
    tags: [TAG],
    summary: 'Read a file',
    description: 'One file’s text, whole or some of its lines; a file that isn’t text comes as base64.',
    request: {
      params,
      query: z.object({
        path: z
          .string()
          .optional()
          .openapi({ description: `The file (${INDEX} by default).` }),
        version: z.coerce.number().int().min(1).optional().openapi({ description: 'The live version by default.' }),
        offset: z.coerce.number().int().min(1).optional().openapi({ description: 'The first line, counted from 1.' }),
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(20_000)
          .optional()
          .openapi({ description: 'At most this many lines.' }),
      }),
    },
    responses: {
      200: ok(
        'The file.',
        z
          .object({
            name: z.string(),
            version: z.number().int().openapi({ description: 'The version read.' }),
            liveVersion: z.number().int(),
            path: z.string(),
            type: z.string(),
            bytes: z.number().int(),
            encoding: z.enum(['utf8', 'base64']),
            content: z.string(),
            totalLines: z.number().int().nullable(),
            nextOffset: z.number().int().nullable().openapi({ description: 'Where to read on, or null at the end.' }),
            _links: LinksSchema,
          })
          .openapi('ArtifactFile', { description: 'A file of an artifact.' }),
      ),
      ...problemResponses(400, 401, 404),
    },
  }),
  restore: createRoute({
    method: 'post',
    path: `${PATH}/{name}/restore`,
    operationId: 'restoreArtifact',
    tags: [TAG],
    summary: 'Go back to a version',
    description: 'Publishes an earlier version’s files again as a new version, so nothing published since is lost.',
    request: {
      params,
      body: body(
        z
          .object({
            baseVersion,
            version: z.number().int().min(1).openapi({ description: 'The version to go back to.' }),
          })
          .openapi('ArtifactRestore', { description: 'The version to publish again.' }),
      ),
    },
    responses: { 201: ok('Published.', PublishedSchema), ...problemResponses(400, 401, 404, 409) },
  }),
  remove: createRoute({
    method: 'delete',
    path: `${PATH}/{name}`,
    operationId: 'deleteArtifact',
    tags: [TAG],
    summary: 'Delete an artifact',
    description: 'Deletes it with every version, for good. Its URL answers 404 at once.',
    request: { params },
    responses: { 204: { description: 'Deleted.' }, ...problemResponses(401, 404) },
  }),
}
