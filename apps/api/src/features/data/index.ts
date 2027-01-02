/**
 * Data: the database behind an artifact, or a deployed app that asked for one, for whoever made it. Visitors and apps
 * reach the same documents through endpoint.ts; these routes and tools are the owner's way in.
 */
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { HAL_JSON, LinksSchema, linksOf, migrate, originOf, problemResponses, ProblemError } from '../../kit/index.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { deploymentsRepo } from '../deployments/repo.js'
import type { Feature } from '../index.js'
import { PERSON_LEVELS, type Rule } from './rules.js'
import { DATA_MIGRATIONS, OpsSchema, QuerySchema, RulesSchema } from './schema.js'
import type { Doc, Op, Reader } from './store.js'

export const PATH = '/api/v1/data'
const TAG = 'Data'

const DocSchema = z
  .object({
    id: z.string(),
    path: z.string(),
    data: z.record(z.string(), z.unknown()),
    version: z.number().int().openapi({ description: 'Send it as ifVersion to change this document.' }),
    updatedAt: z.string(),
    by: z.string().nullable().openapi({ description: 'The id of whoever made it.' }),
  })
  .openapi('DataDocument', { description: 'A document.' })
const name = z.string().min(1).max(40).openapi({ description: 'The artifact’s name, or the deployment’s.' })
const params = z.object({ name })
const as = z.string().max(80).optional().openapi({
  description:
    'Answer as someone else would be answered, to check the rules: view (only the URL), write (anyone invited), or a person’s id from the artifact’s people.',
})
const ok = <Schema extends z.ZodTypeAny>(description: string, schema: Schema) => ({
  content: { [HAL_JSON]: { schema } },
  description,
})
const body = <Schema extends z.ZodTypeAny>(schema: Schema) => ({
  required: true,
  content: { 'application/json': { schema } },
})
const InfoSchema = z
  .object({
    name: z.string(),
    you: z.string().nullable().openapi({ description: 'Your id in its data: data/users/<it>/ is yours alone.' }),
    documents: z.number().int(),
    maxDocuments: z.number().int(),
    bytes: z.number().int(),
    maxBytes: z.number().int(),
    collections: z.array(z.object({ name: z.string(), documents: z.number().int() })),
    rules: RulesSchema,
    copies: z.array(z.string()).openapi({
      description: 'Days there is a copy from, each made before that day’s first change: restore one to go back.',
    }),
    _links: LinksSchema,
  })
  .openapi('DataInfo', { description: 'What a database holds, and who may use it.' })

const routes = {
  info: createRoute({
    method: 'get',
    path: `${PATH}/{name}`,
    operationId: 'getDataInfo',
    tags: [TAG],
    summary: 'A database',
    description: 'Its collections, size, rules and the days it can go back to.',
    request: { params },
    responses: { 200: ok('The database.', InfoSchema), ...problemResponses(401, 404) },
  }),
  get: createRoute({
    method: 'get',
    path: `${PATH}/{name}/document`,
    operationId: 'getDocument',
    tags: [TAG],
    summary: 'Read a document',
    description: 'One document by its path, or null when it isn’t there.',
    request: {
      params,
      query: z.object({
        path: z.string().openapi({ description: 'collection/id.', example: 'tasks/t1' }),
        as,
      }),
    },
    responses: {
      200: ok(
        'The document, or null.',
        z
          .object({ document: DocSchema.nullable(), _links: LinksSchema })
          .openapi('DataDocumentAnswer', { description: 'A document, if it is there.' }),
      ),
      ...problemResponses(400, 401, 404),
    },
  }),
  query: createRoute({
    method: 'post',
    path: `${PATH}/{name}/query`,
    operationId: 'queryDocuments',
    tags: [TAG],
    summary: 'Find documents',
    description: 'A collection’s documents, filtered and sorted. Unsorted, `next` leads to the next page.',
    request: {
      params,
      body: body(QuerySchema.extend({ as }).openapi('DataQueryInput', { description: 'What to find.' })),
    },
    responses: {
      200: ok(
        'The documents.',
        z
          .object({ documents: z.array(DocSchema), next: z.string().nullable(), _links: LinksSchema })
          .openapi('DataPage', { description: 'Documents found.' }),
      ),
      ...problemResponses(400, 401, 404),
    },
  }),
  write: createRoute({
    method: 'post',
    path: `${PATH}/{name}/write`,
    operationId: 'writeDocuments',
    tags: [TAG],
    summary: 'Write documents',
    description:
      'Up to 50 changes, all written or none. A document that exists is changed only with `ifVersion`, the version you read, so nobody’s change is lost. Open pages show the change at once.',
    request: {
      params,
      body: body(z.object({ ops: OpsSchema, as }).openapi('DataWrite', { description: 'The changes.' })),
    },
    responses: {
      200: ok(
        'Written.',
        z
          .object({
            written: z.array(z.object({ path: z.string(), version: z.number().int().nullable() })),
            _links: LinksSchema,
          })
          .openapi('DataWritten', { description: 'Each document’s new version, null for a deleted one.' }),
      ),
      ...problemResponses(400, 401, 403, 404, 409, 413, 422),
    },
  }),
  rules: createRoute({
    method: 'put',
    path: `${PATH}/{name}/rules`,
    operationId: 'setDataRules',
    tags: [TAG],
    summary: 'Say who may read and write what',
    description:
      'Replaces an artifact’s rules. Each sets the least someone must be at a path and under it: view (anyone with the URL), write (invited), admin (owners); and for writing `creator`: anyone invited may make a document there, and only whoever made it, or an owner, may change or delete it. `"votes/{self}"` is each person’s own part of votes; `self` on the rule above it means nobody else, the owner included. With no rules, anyone reads, invited people write, and data/users/<id>/ is private. Checked at every call, from now on.',
    request: {
      params,
      body: body(z.object({ rules: RulesSchema }).openapi('DataRules', { description: 'All its rules.' })),
    },
    responses: { 200: ok('The database.', InfoSchema), ...problemResponses(400, 401, 404) },
  }),
  restore: createRoute({
    method: 'post',
    path: `${PATH}/{name}/restore`,
    operationId: 'restoreData',
    tags: [TAG],
    summary: 'Go back to a day',
    description: 'Puts back the copy made before a day’s first change. Everything written since then is gone.',
    request: {
      params,
      body: body(
        z
          .object({
            day: z
              .string()
              .regex(/^\d{4}-\d{2}-\d{2}$/)
              .openapi({ description: 'One of `copies`.' }),
          })
          .openapi('DataRestore', { description: 'The day to go back to.' }),
      ),
    },
    responses: { 200: ok('The database.', InfoSchema), ...problemResponses(400, 401, 404) },
  }),
}

const at = (database: string, rest = '') => `${PATH}/${encodeURIComponent(database)}${rest}`
const nameInput = z.string().describe('The artifact’s name, or a deployment’s that was deployed with data: true.')
const asInput = z
  .string()
  .optional()
  .describe(
    'Do it as someone else, to check the rules: view (a visitor), write (anyone invited), or a person’s id from list_artifact_people.',
  )
const lineOf = (doc: Doc) => `${doc.path} (version ${doc.version}) ${JSON.stringify(doc.data)}`
const ruleLine = (rule: Rule) =>
  `- "${rule.path}":${rule.read ? ` read ${rule.read}` : ''}${rule.write ? ` write ${rule.write}` : ''}`
const infoText = (info: z.infer<typeof InfoSchema>) =>
  [
    `${info.name}: ${info.documents} documents, ${Math.ceil(info.bytes / 1024)} KiB of ${Math.round(info.maxBytes / 1024 / 1024)} MiB.`,
    ...info.collections.map((one) => `- ${one.name}: ${one.documents}`),
    info.rules.length
      ? `Rules:\n${info.rules.map(ruleLine).join('\n')}`
      : 'Rules: none, so anyone with the URL reads, invited people write, and data/users/<id>/ is private to each.',
    ...(info.you ? [`Your id in it: ${info.you}`] : []),
    ...(info.copies.length ? [`Can go back to: ${info.copies.join(', ')}`] : []),
  ].join('\n')

const tools: McpTool[] = [
  mcpTool({
    name: 'db_query',
    title: 'Find documents',
    description:
      'The documents of one collection in an artifact’s database (or a deployed app’s), filtered and sorted, each with its version. What people entered on a page is here. db_info lists the collections.',
    input: z.object({
      name: nameInput,
      collection: z.string().describe('e.g. tasks.'),
      where: z
        .array(
          z.object({
            field: z.string(),
            op: z.enum(['==', '!=', '<', '<=', '>', '>=', 'in', 'not-in', 'array-contains']),
            value: z.unknown(),
          }),
        )
        .optional()
        .describe('Filters on top-level fields; all must hold.'),
      orderBy: z
        .object({ field: z.string(), direction: z.enum(['asc', 'desc']).optional() })
        .optional()
        .describe('A top-level field to sort by.'),
      limit: z.number().int().min(1).max(1000).optional().describe('At most this many (100).'),
      after: z.string().optional().describe('The next of the page before.'),
      as: asInput,
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'db query', examples: [{ run: 'db query team-lunch --collection votes', about: 'Every vote' }] },
    call: ({ name: database, ...query }) => ({ method: 'POST', path: at(database, '/query'), body: query }),
    summarize: (page: { documents: Doc[]; next: string | null }) =>
      [
        ...(page.documents.length ? page.documents.map(lineOf) : ['Nothing found.']),
        ...(page.next ? [`More: after "${page.next}".`] : []),
      ].join('\n'),
  }),
  mcpTool({
    name: 'db_get',
    title: 'Read a document',
    description: 'One document by its path, with its version.',
    input: z.object({ name: nameInput, path: z.string().describe('collection/id, e.g. tasks/t1.'), as: asInput }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'db get', examples: [{ run: 'db get team-lunch --path votes/v1', about: 'One document' }] },
    call: ({ name: database, ...query }) => ({ path: at(database, '/document'), query }),
    summarize: (r: { document: Doc | null }) => (r.document ? lineOf(r.document) : 'It isn’t there.'),
  }),
  mcpTool({
    name: 'db_write',
    title: 'Write documents',
    description:
      'Writes up to 50 changes to an artifact’s database, all or none; pages that are open show them at once, with nothing to publish. set writes a whole document, create only a new one, merge and update some fields ({"__delete__": true} takes one out), delete removes it. To change a document that exists, pass ifVersion, the version you read. Give new documents random ids, never names or emails.',
    input: z.object({
      name: nameInput,
      ops: z
        .array(
          z.object({
            op: z.enum(['set', 'create', 'merge', 'update', 'delete']),
            path: z.string().describe('collection/id.'),
            data: z.record(z.string(), z.unknown()).optional().describe('The fields; not for delete.'),
            ifVersion: z.number().int().min(0).optional().describe('The version you read.'),
          }),
        )
        .describe('The changes, in order.'),
      as: asInput,
    }),
    annotations: { destructiveHint: true, openWorldHint: false },
    cli: {
      name: 'db write',
      examples: [
        {
          run: `db write team-lunch --ops '[{"op":"set","path":"options/o1","data":{"title":"Soup"}}]'`,
          about: 'One document',
        },
      ],
    },
    call: ({ name: database, ...rest }) => ({ method: 'POST', path: at(database, '/write'), body: rest }),
    summarize: (r: { written: { path: string; version: number | null }[] }) =>
      r.written
        .map((one) => (one.version === null ? `${one.path} deleted` : `${one.path} is at version ${one.version}`))
        .join('\n'),
  }),
  mcpTool({
    name: 'db_info',
    title: 'A database',
    description:
      'What an artifact’s database holds: its collections, size, rules, your own id in it, and the days it can go back to.',
    input: z.object({ name: nameInput }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'db info', examples: [{ run: 'db info team-lunch', about: 'Its collections and rules' }] },
    call: ({ name: database }) => ({ path: at(database) }),
    summarize: infoText,
  }),
  mcpTool({
    name: 'db_set_rules',
    title: 'Who may read and write what',
    description:
      'Replaces the rules of an artifact’s database. Levels: view (anyone with the URL), write (invited), admin (owners). First come, and nobody takes it from them: [{"path":"seats","read":"view","write":"creator"}], with pages calling create on seats/<the seat>. Everyone reads, each changes only their own: [{"path":"votes","read":"view","write":"admin"},{"path":"votes/{self}","write":"write"}], with pages writing votes/<the person’s id>. write "self" on the first rule keeps even the owner from changing an entry. [] goes back to the default: anyone reads, invited people write. Check with db_query and as.',
    input: z.object({
      name: nameInput,
      rules: z
        .array(
          z.object({
            path: z.string().describe('"" for everything, "votes", or "votes/{self}".'),
            read: z.enum(['view', 'write', 'admin', 'self']).optional(),
            write: z.enum(['view', 'write', 'creator', 'admin', 'self']).optional(),
          }),
        )
        .describe('All the rules.'),
    }),
    annotations: { idempotentHint: true, openWorldHint: false },
    cli: {
      name: 'db set-rules',
      examples: [
        {
          run: `db set-rules team-lunch --rules '[{"path":"options","write":"admin"}]'`,
          about: 'Only owners change options',
        },
      ],
    },
    call: ({ name: database, rules }) => ({ method: 'PUT', path: at(database, '/rules'), body: { rules } }),
    summarize: infoText,
  }),
  mcpTool({
    name: 'db_restore',
    title: 'Go back to a day',
    description:
      'Puts a database back to how it was before a day’s first change (db_info lists the days). Everything written since is gone, so only when the user asks.',
    input: z.object({ name: nameInput, day: z.string().describe('e.g. 2027-01-31.') }),
    annotations: { destructiveHint: true, openWorldHint: false },
    cli: {
      name: 'db restore',
      examples: [{ run: 'db restore team-lunch --day 2027-01-31 --yes', about: 'As it was that morning' }],
    },
    call: ({ name: database, day }) => ({ method: 'POST', path: at(database, '/restore'), body: { day } }),
    summarize: infoText,
  }),
]

export const feature: Feature = {
  name: 'data',
  switch: 'artifacts',
  tag: { name: TAG, description: 'The small live database behind an artifact, or a deployed app that asked for one.' },
  migrations: DATA_MIGRATIONS,
  register: async (app, { db, parts }) => {
    await migrate(db, 'data', DATA_MIGRATIONS)
    const { data, dataRules, artifacts, people, access } = parts

    /** The database this caller owns by this name, and who they are in it. */
    const mine = async (c: Context, database: string) => {
      const artifact = await artifacts.get(database)
      const deployment = artifact ? undefined : await deploymentsRepo(db).get(database)
      const found = artifact ?? (deployment?.dataToken ? deployment : undefined)
      if (!found || !access.canSee(c, found.owner))
        throw new ProblemError('not_found', {
          detail: `No artifact or app with data is called "${database}". list_artifacts and list_deployments show yours.`,
        })
      return {
        you: artifact ? (await people.owner(database)).id : null,
        rules: await dataRules.get(database),
        artifact,
      }
    }
    /** The owner, or whoever `level` names: a level, or the id of one of the artifact's people. */
    const readerAs = async (
      { you, rules, artifact }: Awaited<ReturnType<typeof mine>>,
      level?: string,
    ): Promise<Reader> => {
      if (level === undefined || level === 'admin') return { rules, viewer: { id: you, level: 'admin' } }
      if (level === 'view') return { rules, viewer: { id: null, level } }
      if (level === 'write') return { rules, viewer: { id: 'someone-invited', level } }
      const person = artifact && (await people.get(artifact.name, level))
      if (!person)
        throw new ProblemError('bad_request', {
          detail: `as takes ${PERSON_LEVELS.join(', ')}, or the id of one of the artifact's people: nobody has "${level}".`,
        })
      return { rules, viewer: { id: person.id, level: person.level } }
    }
    const linksFor = (c: Context, database: string) =>
      linksOf(originOf(c), { self: at(database), rules: at(database, '/rules') })
    const infoOf = async (c: Context, database: string) => {
      const { you, rules } = await mine(c, database)
      return { name: database, you, ...data.usage(database), rules, _links: linksFor(c, database) }
    }

    const info: RouteHandler<typeof routes.info> = async (c) => c.json(await infoOf(c, c.req.valid('param').name), 200)
    const get: RouteHandler<typeof routes.get> = async (c) => {
      const { name: database } = c.req.valid('param')
      const query = c.req.valid('query')
      const reader = await readerAs(await mine(c, database), query.as)
      return c.json({ document: data.get(database, query.path, reader) ?? null, _links: linksFor(c, database) }, 200)
    }
    const query: RouteHandler<typeof routes.query> = async (c) => {
      const { name: database } = c.req.valid('param')
      const { as: level, ...wanted } = c.req.valid('json')
      const { docs, next } = data.query(database, wanted, await readerAs(await mine(c, database), level))
      return c.json({ documents: docs, next, _links: linksFor(c, database) }, 200)
    }
    const write: RouteHandler<typeof routes.write> = async (c) => {
      const { name: database } = c.req.valid('param')
      const { ops, as: level } = c.req.valid('json')
      const reader = await readerAs(await mine(c, database), level)
      return c.json(
        { written: data.write(database, ops as Op[], reader, { strict: true }), _links: linksFor(c, database) },
        200,
      )
    }
    const setRules: RouteHandler<typeof routes.rules> = async (c) => {
      const { name: database } = c.req.valid('param')
      if (!(await mine(c, database)).artifact)
        throw new ProblemError('bad_request', {
          detail: 'An app’s server decides who may do what: rules are for artifacts.',
        })
      await dataRules.set(database, c.req.valid('json').rules)
      return c.json(await infoOf(c, database), 200)
    }
    const restore: RouteHandler<typeof routes.restore> = async (c) => {
      const { name: database } = c.req.valid('param')
      await mine(c, database)
      data.restore(database, c.req.valid('json').day)
      return c.json(await infoOf(c, database), 200)
    }
    app.openapi(routes.info, info)
    app.openapi(routes.get, get)
    app.openapi(routes.query, query)
    app.openapi(routes.write, write)
    app.openapi(routes.rules, setRules)
    app.openapi(routes.restore, restore)
  },
  tools,
  samples: async (request) => {
    const made = await request('/api/v1/artifacts', {
      method: 'POST',
      body: JSON.stringify({ files: [{ path: 'index.html', content: '<title>Data</title>' }] }),
    })
    const { name: database } = (await made.json()) as { name: string }
    await request(at(database, '/write'), {
      method: 'POST',
      body: JSON.stringify({ ops: [{ op: 'set', path: 'tasks/t1', data: { title: 'Call the bank' } }] }),
    })
    return {
      db_query: { name: database, collection: 'tasks' },
      db_get: { name: database, path: 'tasks/t1' },
      db_write: { name: database, ops: [{ op: 'create', path: 'tasks/t2', data: { title: 'Buy milk' } }] },
      db_info: { name: database },
      db_set_rules: { name: database, rules: [{ path: 'tasks', write: 'write' }] },
      db_restore: { name: database, day: new Date().toISOString().slice(0, 10) },
    }
  },
}
