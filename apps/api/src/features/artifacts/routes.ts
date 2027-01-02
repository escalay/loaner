/** The artifacts routes as OpenAPI contracts. */
import { createRoute, z } from '@hono/zod-openapi'
import { cursorQuery, HAL_JSON, limitQuery, LinksSchema, pageSchema, problemResponses } from '../../kit/index.js'
import { isShareName } from '../ports/share.js'
import { TOPICS } from './guide.js'
import { INDEX, MAX_FILE_BYTES, MAX_FILES, MAX_VERSION_BYTES } from './files.js'

export const PATH = '/api/v1/artifacts'
/** Beside the artifacts, not under them, where it would take a name. */
export const GUIDE_PATH = '/api/v1/artifact-guide'
export const UPLOADS_PATH = '/api/v1/artifact-uploads'
export const LOOKS_PATH = '/api/v1/artifact-looks'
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
    locked: z.boolean().openapi({ description: 'Whether its URL asks for a password.' }),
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

const PersonSchema = z
  .object({
    id: z.string().openapi({ description: 'What its data calls them.' }),
    name: z.string(),
    level: z.enum(['write', 'admin']),
    owner: z.boolean(),
    createdAt: z.string(),
    seenAt: z.string().nullable().openapi({ description: 'When they last opened it.' }),
  })
  .openapi('ArtifactPerson', { description: 'Someone who may do more than look.' })
const InvitedSchema = PersonSchema.extend({
  link: z.string().openapi({ description: 'Opens the artifact as them. Shown once: send it to them and nobody else.' }),
  _links: LinksSchema,
}).openapi('ArtifactInvited', { description: 'A person, with a new personal link.' })
const personParams = params.extend({
  person: z.string().min(1).max(80).openapi({ description: 'Their id, or `me` for yourself.' }),
})

export const routes = {
  guide: createRoute({
    method: 'get',
    path: GUIDE_PATH,
    operationId: 'getArtifactGuide',
    tags: [TAG],
    summary: 'How to make a good artifact',
    description:
      'One topic of the guide: publishing, design and the theme, charts, diagrams, saved data, inviting people, or a whole page to start from. With no topic, where to start and the list of topics.',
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
          .object({
            name: name.optional(),
            title: title.optional(),
            label: label.optional(),
            files: files.min(1),
            password: z
              .string()
              .min(4)
              .max(200)
              .optional()
              .openapi({ description: 'Ask whoever opens it for this password, from the first moment.' }),
          })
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
  look: createRoute({
    method: 'post',
    path: `${PATH}/{name}/look`,
    operationId: 'lookAtArtifact',
    tags: [TAG],
    summary: 'Open it in a browser and see',
    description:
      'Opens the artifact in a real browser, as a visitor with only the URL sees it, or `as` someone invited: on a desktop, and on a phone in dark. Answers what went wrong (script errors, what was blocked or missing, a page too wide for a phone) and a picture of each, kept for an hour. Takes about ten seconds, on a machine that is gone afterwards.',
    request: {
      params,
      query: z.object({
        path: z
          .string()
          .max(300)
          .regex(/^\/(?!\/)/)
          .optional()
          .openapi({ description: 'Another page of it, e.g. /about.' }),
        as: z.string().max(80).optional().openapi({
          description:
            'Look as someone invited: their id, or `me` for the owner. Without it, as a visitor with only the URL.',
        }),
        from: z.coerce.number().int().min(0).max(100_000).optional().openapi({
          description: 'Start the pictures this many pixels down, for the rest of a long page.',
        }),
      }),
    },
    responses: {
      200: ok(
        'What a visitor sees.',
        z
          .object({
            name: z.string(),
            version: z.number().int(),
            title: z.string(),
            problems: z.array(z.object({ kind: z.string(), text: z.string() })),
            pageHeights: z.object({ desktop: z.number().int(), phone: z.number().int() }).openapi({
              description:
                'How tall the page is on each screen, in pixels. A picture shows 2,000 of them, starting at `from`.',
            }),
            pictures: z
              .object({ desktop: z.string(), phone: z.string() })
              .openapi({ description: 'PNGs that open with no key for an hour. Look at both.' }),
            _links: LinksSchema,
          })
          .openapi('ArtifactLook', { description: 'How an artifact looks, and what went wrong as it opened.' }),
      ),
      ...problemResponses(400, 401, 404, 409, 503),
    },
  }),
  picture: createRoute({
    method: 'get',
    path: `${LOOKS_PATH}/{id}/{picture}`,
    operationId: 'getArtifactPicture',
    tags: [TAG],
    summary: 'A picture of an artifact',
    description: 'From `pictures` of a look. No key: its address is the secret.',
    security: [],
    request: {
      params: z.object({
        id: z
          .string()
          .regex(/^[a-z0-9]{32}$/)
          .openapi({ description: 'From the address.' }),
        picture: z.enum(['desktop.png', 'phone.png']).openapi({ description: 'Which one.' }),
      }),
    },
    responses: {
      200: {
        content: { 'image/png': { schema: z.string().openapi({ format: 'binary', description: 'A PNG.' }) } },
        description: 'The picture.',
      },
      ...problemResponses(404),
    },
  }),
  people: createRoute({
    method: 'get',
    path: `${PATH}/{name}/people`,
    operationId: 'listArtifactPeople',
    tags: [TAG],
    summary: 'The people of an artifact',
    description: 'Its owner (you) and everyone invited, with when each last opened it.',
    request: { params },
    responses: {
      200: ok(
        'Its people.',
        z
          .object({ count: z.number().int(), people: z.array(PersonSchema), _links: LinksSchema })
          .openapi('ArtifactPeople', { description: 'The people of an artifact.' }),
      ),
      ...problemResponses(401, 404),
    },
  }),
  invite: createRoute({
    method: 'post',
    path: `${PATH}/{name}/people`,
    operationId: 'inviteToArtifact',
    tags: [TAG],
    summary: 'Invite someone',
    description:
      'Adds a person by name and answers their personal link, once. It opens the artifact as them on any device, so what they write is theirs, until they are taken off. Whoever they pass it to acts as them.',
    request: {
      params,
      body: body(
        z
          .object({
            name: z
              .string()
              .trim()
              .min(1)
              .max(80)
              .openapi({ description: 'What the artifact calls them.', example: 'Ana' }),
            level: z.enum(['write', 'admin']).default('write').openapi({
              description: 'write: changes shared data, as its rules allow. admin: what the rules keep for owners too.',
            }),
          })
          .openapi('ArtifactInvite', { description: 'Who to invite.' }),
      ),
    },
    responses: { 201: ok('Invited.', InvitedSchema), ...problemResponses(400, 401, 404, 409, 422) },
  }),
  link: createRoute({
    method: 'post',
    path: `${PATH}/{name}/people/{person}/links`,
    operationId: 'createArtifactLink',
    tags: [TAG],
    summary: 'A new personal link',
    description:
      'Another link for someone invited, or for yourself (`me`), since a link is shown only once. The ones they have go on working unless `endOthers` is true.',
    request: {
      params: personParams,
      body: body(
        z
          .object({ endOthers: z.boolean().default(false).openapi({ description: 'Stop every link they had.' }) })
          .openapi('ArtifactLinkInput', { description: 'How to make the link.' }),
      ),
    },
    responses: { 201: ok('The link.', InvitedSchema), ...problemResponses(400, 401, 404) },
  }),
  changePerson: createRoute({
    method: 'patch',
    path: `${PATH}/{name}/people/{person}`,
    operationId: 'changeArtifactPerson',
    tags: [TAG],
    summary: 'Rename someone, or change what they may do',
    description: 'Their links go on working. You are called "Owner" until you give yourself (`me`) a name.',
    request: {
      params: personParams,
      body: body(
        z
          .object({
            name: z.string().trim().min(1).max(80).optional(),
            level: z.enum(['write', 'admin']).optional().openapi({ description: 'The owner’s stays admin.' }),
          })
          .openapi('ArtifactPersonChange', { description: 'What to change.' }),
      ),
    },
    responses: {
      200: ok('The person.', PersonSchema.extend({ _links: LinksSchema })),
      ...problemResponses(400, 401, 404),
    },
  }),
  uninvite: createRoute({
    method: 'delete',
    path: `${PATH}/{name}/people/{person}`,
    operationId: 'removeArtifactPerson',
    tags: [TAG],
    summary: 'Take someone off',
    description: 'Their links stop at once. What they wrote stays, under their name.',
    request: { params: personParams },
    responses: { 204: { description: 'Taken off.' }, ...problemResponses(400, 401, 404) },
  }),
  upload: createRoute({
    method: 'post',
    path: UPLOADS_PATH,
    operationId: 'createArtifactUpload',
    tags: [TAG],
    summary: 'A link to publish a folder with',
    description:
      'For files on a computer rather than in a request: answers a link that takes a folder with no key for an hour, and the command that sends it. Each time the folder is sent it is published whole, at the same URL.',
    request: {
      body: body(
        z
          .object({
            name: z
              .string()
              .optional()
              .openapi({ description: 'An artifact of yours to publish to, or a name for a new one.' }),
            title: title.optional(),
          })
          .openapi('ArtifactUploadInput', { description: 'What the folder becomes.' }),
      ),
    },
    responses: {
      201: ok(
        'The link.',
        z
          .object({
            url: z.string(),
            expiresAt: z.string(),
            send: z.string().openapi({ description: 'The command to run where the folder is.' }),
            _links: LinksSchema,
          })
          .openapi('ArtifactUpload', { description: 'A link that publishes the folder sent to it.' }),
      ),
      ...problemResponses(400, 401, 409),
    },
  }),
  send: createRoute({
    method: 'put',
    path: `${UPLOADS_PATH}/{token}`,
    operationId: 'sendArtifactUpload',
    tags: [TAG],
    summary: 'Publish a folder',
    description: `The link's other end: a tar.gz of the folder, its files at the top. No key, since the link is one. Hidden files are left out. ${LIMITS}`,
    security: [],
    request: {
      params: z.object({ token: z.string().min(1).max(80).openapi({ description: 'From the link.' }) }),
      body: {
        required: true,
        content: { 'application/gzip': { schema: z.string().openapi({ format: 'binary', description: 'A tar.gz.' }) } },
      },
    },
    responses: { 201: ok('Published.', PublishedSchema), ...problemResponses(400, 404, 409, 413) },
  }),
}
