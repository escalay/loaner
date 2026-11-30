/**
 * Templates: what a machine starts from beside a distro's own image, E2B's idea. One is made from any image or a
 * Dockerfile; the server builds it in the background on every engine (the image, then the machine layer on top:
 * the user, sudo, the tools the API leans on), and `POST /api/v1/machines {template}` starts machines from it in about
 * a second. On wasm a template is a snapshot: FROM debian or alpine, its RUN lines run, then saved. Handlers and tools
 * live here: they are small.
 */
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi'
import { HAL_JSON, LinksSchema, linksOf, migrate, originOf, problemResponses, ProblemError } from '../../kit/index.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { applyWait, retryAfter, waitQuery, waitSeconds } from '../../kit/streams/index.js'
import type { Runtime } from '../../drivers/index.js'
import type { Feature } from '../index.js'
import { ensureBuiltins } from './builtin.js'
import { templatesRepo } from './repo.js'
import { TEMPLATE_STATUSES, TEMPLATES_MIGRATIONS, type TemplateRow } from './schema.js'

const TAG = 'Templates'
export const PATH = '/api/v1/templates'
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/
const MAX_DOCKERFILE = 64 * 1024

// No example here: the endpoint list would show it as a real path (`/api/v1/templates/python-ml`)
const name = z.string().regex(NAME, 'a name is lower-case letters, digits and dashes, e.g. "python-ml"').openapi({
  description: 'Its name: lower-case letters, digits and dashes, e.g. "python-ml".',
})

const TemplateSchema = z
  .object({
    name: z.string(),
    status: z.enum(TEMPLATE_STATUSES).openapi({
      description:
        '`building` (follow it with `?wait=25`), `ready` (machines can start from it), `failed` (`error` says why).',
    }),
    image: z.string().nullable(),
    dockerfile: z.string().nullable(),
    distro: z
      .string()
      .nullable()
      .openapi({ description: 'What its machines run, once built: debian (Debian, Ubuntu) or alpine.' }),
    runtime: z.string().openapi({ description: 'What runs its machines: container or wasm.' }),
    memoryMiB: z.number().nullable().openapi({
      description: 'On wasm, the memory its machines run with (their disk lives in it); null on container.',
    }),
    error: z.string().nullable(),
    builtin: z
      .boolean()
      .openapi({ description: 'One of Loaner\u2019s own: every key can start machines from it, none can delete it.' }),
    createdAt: z.string(),
    readyAt: z.string().nullable(),
    _links: LinksSchema,
  })
  .openapi('Template', {
    description: 'What machines can start from: an image or a Dockerfile, with the machine layer on top.',
  })

const CreateSchema = z
  .object({
    name,
    image: z.string().min(1).max(512).optional().openapi({
      description:
        'An image to start from: Debian, Ubuntu or Alpine based (apt or apk), e.g. `python:3.13-slim`, `node:22`.',
      example: 'python:3.13-slim',
    }),
    dockerfile: z.string().min(1).max(MAX_DOCKERFILE).optional().openapi({
      description:
        'A Dockerfile instead: FROM a Debian, Ubuntu or Alpine image, then RUN and ENV (no COPY: there are no files to copy from).',
      example: 'FROM python:3.13-slim\nRUN pip install numpy pandas\n',
    }),
    runtime: z.enum(['container', 'wasm']).optional().openapi({
      description:
        'What runs its machines (default: container where the server has it). A wasm template starts FROM debian or FROM alpine and installs the rest with RUN, slower to build and to run, on any server.',
    }),
    memoryMiB: z.number().int().min(256).optional().openapi({
      description:
        'On wasm, the memory its machines run with (default 2048): their disk lives in it, so give a big install room (a browser wants 4096).',
    }),
  })
  .refine((input) => Boolean(input.image) !== Boolean(input.dockerfile), {
    message: 'Give one of image or dockerfile.',
  })
  .openapi('TemplateInput', { description: 'A template from an image or a Dockerfile.' })

const ok = <Schema extends z.ZodTypeAny>(description: string, schema: Schema) => ({
  content: { [HAL_JSON]: { schema } },
  description,
})

const routes = {
  create: createRoute({
    method: 'post',
    path: PATH,
    operationId: 'createTemplate',
    tags: [TAG],
    summary: 'Make a template',
    description:
      'Builds a template from an image or a Dockerfile, in the background: answers 202 with `Location`; `GET` it with `?wait=25` until `status` is `ready`. A build takes a minute or so (longer for big installs). Then `POST /api/v1/machines {"template": name}`.',
    request: { body: { required: true, content: { 'application/json': { schema: CreateSchema } } } },
    responses: { 202: ok('Building.', TemplateSchema), ...problemResponses(400, 401, 409) },
  }),
  list: createRoute({
    method: 'get',
    path: PATH,
    operationId: 'listTemplates',
    tags: [TAG],
    summary: 'Templates',
    description: 'Every template you can start machines from, the newest first.',
    responses: {
      200: ok(
        'The templates.',
        z
          .object({
            count: z.number().int(),
            _embedded: z.object({ templates: z.array(TemplateSchema) }),
            _links: LinksSchema,
          })
          .openapi('TemplateList', { description: 'Templates.' }),
      ),
      ...problemResponses(401),
    },
  }),
  get: createRoute({
    method: 'get',
    path: `${PATH}/{name}`,
    operationId: 'getTemplate',
    tags: [TAG],
    summary: 'One template',
    description: 'A template and how its build went. With `?wait=25` it answers as soon as a build in progress ends.',
    request: { params: z.object({ name }), query: z.object({ wait: waitQuery }) },
    responses: { 200: ok('The template.', TemplateSchema), ...problemResponses(401, 404) },
  }),
  remove: createRoute({
    method: 'delete',
    path: `${PATH}/{name}`,
    operationId: 'deleteTemplate',
    tags: [TAG],
    summary: 'Delete a template',
    description: 'No new machine starts from it; machines already running from it go on.',
    request: { params: z.object({ name }) },
    responses: { 204: { description: 'Deleted.' }, ...problemResponses(401, 404, 409) },
  }),
}

type Card = ReturnType<typeof cardOf>
const cardOf = (origin: string, row: TemplateRow) => ({
  name: row.name,
  status: row.status,
  image: row.image,
  dockerfile: row.dockerfile,
  distro: row.distro,
  runtime: row.runtime ?? 'container',
  memoryMiB: row.memoryMiB,
  error: row.error,
  builtin: row.builtin,
  createdAt: row.createdAt,
  readyAt: row.readyAt,
  _links: linksOf(origin, {
    self: `${PATH}/${row.name}`,
    ...(row.status === 'building' ? { wait: `${PATH}/${row.name}?wait=25` } : {}),
    list: PATH,
  }),
})
const line = (t: Card) =>
  `${t.name} · ${t.status}${t.builtin ? ' · built in' : ''}${t.distro ? ` · ${t.distro}` : ''} · from ${t.image ?? 'a Dockerfile'}${t.error ? ` · ${t.error.split('\n')[0]}` : ''}`

const tools: McpTool[] = [
  mcpTool({
    name: 'create_template',
    title: 'Make a template',
    description:
      'Builds a template machines start from, from an image ("python:3.13-slim", "node:22") or a Dockerfile (FROM, RUN, ENV): tools installed once, every machine ready in a second. Builds in the background; get_template with wait 25 until ready, then create_machine with template.',
    input: z.object({
      name: z.string().describe('Its name: lower-case letters, digits and dashes.'),
      image: z.string().optional().describe('An image to start from (Debian, Ubuntu or Alpine based).'),
      dockerfile: z
        .string()
        .optional()
        .describe('A Dockerfile instead: FROM a Debian, Ubuntu or Alpine image, then RUN and ENV.'),
    }),
    annotations: { openWorldHint: true },
    cli: {
      name: 'template create',
      examples: [{ run: 'template create --name py --image python:3.13-slim', about: 'Python ready' }],
    },
    call: (body) => ({ method: 'POST', path: PATH, body }),
    summarize: (t: Card) =>
      `${line(t)}\n${t.status === 'building' ? `get_template "${t.name}" with wait 25 until ready.` : ''}`.trim(),
  }),
  mcpTool({
    name: 'list_templates',
    title: 'Templates',
    description: 'The templates machines can start from (create_machine with template).',
    input: z.object({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'template list', examples: [{ run: 'template list', about: 'What machines can start from' }] },
    call: () => ({ path: PATH }),
    summarize: (page: { _embedded: { templates: Card[] } }) =>
      page._embedded.templates.map(line).join('\n') || 'No templates yet. create_template makes one.',
  }),
  mcpTool({
    name: 'get_template',
    title: 'One template',
    description: 'A template and how its build went; with wait it answers as soon as a build in progress ends.',
    input: z.object({
      name: z.string().describe('The template’s name.'),
      wait: z
        .number()
        .int()
        .min(0)
        .max(25)
        .optional()
        .describe('Seconds to wait for a build in progress (at most 25).'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'template view', examples: [{ run: 'template view py --wait 25', about: 'Wait for its build' }] },
    call: ({ name, wait }) => ({
      path: `${PATH}/${encodeURIComponent(name)}`,
      query: wait === undefined ? {} : { wait },
    }),
    summarize: (t: Card) =>
      [line(t), t.status === 'ready' ? `create_machine with template "${t.name}".` : '', t.error ? t.error : '']
        .filter(Boolean)
        .join('\n'),
  }),
  mcpTool({
    name: 'delete_template',
    title: 'Delete a template',
    description: 'No new machine starts from it; running ones go on.',
    input: z.object({ name: z.string().describe('The template’s name.') }),
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    cli: { name: 'template delete', examples: [{ run: 'template delete py', about: 'Remove it' }] },
    call: ({ name }) => ({ method: 'DELETE', path: `${PATH}/${encodeURIComponent(name)}` }),
    summarize: () => 'Deleted.',
  }),
]

export const feature: Feature = {
  name: 'templates',
  tag: { name: TAG, description: 'What machines start from: any image or a Dockerfile, built once.' },
  migrations: TEMPLATES_MIGRATIONS,
  register: async (app, { db, env, parts }) => {
    await migrate(db, 'templates', TEMPLATES_MIGRATIONS)
    const repo = templatesRepo(db)
    const visible = async (c: Parameters<typeof parts.access.canSee>[0], templateName: string) => {
      const row = await repo.get(templateName)
      if (!row || !(row.builtin || parts.access.canSee(c, row.owner)))
        throw new ProblemError('not_found', { detail: `No template "${templateName}". GET ${PATH} lists them.` })
      return row
    }

    /** Builds it in the background: ready with its distro, or failed with the build's own last lines. */
    const build = async (row: TemplateRow) => {
      try {
        const { distro } = await parts.machines.buildTemplate(
          {
            ...(row.image ? { image: row.image } : {}),
            ...(row.dockerfile ? { dockerfile: row.dockerfile } : {}),
            ...(row.memoryMiB ? { memoryMiB: row.memoryMiB } : {}),
          },
          (row.runtime ?? 'container') as Runtime,
        )
        await repo.update(row.name, { status: 'ready', distro, readyAt: new Date().toISOString() })
      } catch (error) {
        await repo.update(row.name, { status: 'failed', error: (error as Error).message.slice(-4_000) })
      }
      parts.machines.templateChanged(row.name)
    }

    const create: RouteHandler<typeof routes.create> = async (c) => {
      const input = c.req.valid('json')
      const runtime = input.runtime ?? parts.machines.templateRuntime()
      if (!runtime || !parts.machines.capabilitiesOf(runtime).templates || !parts.machines.runtimes().includes(runtime))
        throw new ProblemError('conflict', {
          detail: `This server runs no ${input.runtime ?? ''} machines that start from templates; it runs ${parts.machines.runtimes().join(', ')}.`,
        })
      if (input.memoryMiB && runtime !== 'wasm')
        throw new ProblemError('bad_request', {
          detail: 'memoryMiB belongs to a wasm template; a container template’s machines take theirs at create.',
        })
      if (input.memoryMiB && input.memoryMiB > parts.machines.limits.maxMemoryMiB)
        throw new ProblemError('bad_request', {
          detail: `memoryMiB ${input.memoryMiB} is more than this server gives a machine (${parts.machines.limits.maxMemoryMiB}).`,
        })
      const existing = await repo.get(input.name)
      if (existing)
        throw new ProblemError('conflict', {
          detail: parts.access.canSee(c, existing.owner)
            ? `There is a template "${input.name}" already (${existing.status}): delete it first, or pick another name.`
            : `"${input.name}" is taken. Pick another name.`,
        })
      const row: TemplateRow = {
        name: input.name,
        image: input.image ?? null,
        dockerfile: input.dockerfile ?? null,
        status: 'building',
        error: null,
        distro: null,
        owner: parts.access.ownerFor(c),
        runtime,
        memoryMiB: runtime === 'wasm' ? (input.memoryMiB ?? 2048) : null,
        builtin: false,
        createdAt: new Date().toISOString(),
        readyAt: null,
      }
      await repo.insert(row)
      void build(row)
      retryAfter(c, 10)
      return c.json(cardOf(originOf(c), row), 202, { location: `${PATH}/${row.name}` })
    }

    const list: RouteHandler<typeof routes.list> = async (c) => {
      const rows = await repo.list(parts.access.scope(c))
      const origin = originOf(c)
      return c.json(
        {
          count: rows.length,
          _embedded: { templates: rows.map((row) => cardOf(origin, row)) },
          _links: linksOf(origin, { self: PATH }),
        },
        200,
      )
    }

    const get: RouteHandler<typeof routes.get> = async (c) => {
      const { name: templateName } = c.req.valid('param')
      const seconds = waitSeconds(c, c.req.valid('query').wait)
      applyWait(c, seconds)
      let row = await visible(c, templateName)
      for (const until = Date.now() + seconds * 1000; row.status === 'building' && Date.now() < until;) {
        await new Promise((resolve) => setTimeout(resolve, 500))
        row = await visible(c, templateName)
      }
      if (row.status === 'building') retryAfter(c, 10)
      return c.json(cardOf(originOf(c), row), 200)
    }

    const remove: RouteHandler<typeof routes.remove> = async (c) => {
      const { name: templateName } = c.req.valid('param')
      const row = await visible(c, templateName)
      if (row.builtin)
        throw new ProblemError('conflict', {
          detail: `"${templateName}" is one of Loaner’s own templates: it stays while TEMPLATES_BUILTIN names it.`,
        })
      await repo.remove(templateName)
      parts.machines.templateChanged(templateName)
      return c.body(null, 204)
    }

    await ensureBuiltins({
      names: (env.TEMPLATES_BUILTIN ?? '')
        .split(',')
        .map((one) => one.trim())
        .filter(Boolean),
      repo,
      build,
      runtime: parts.machines.templateRuntime(),
    })

    app.openapi(routes.create, create)
    app.openapi(routes.list, list)
    app.openapi(routes.get, get)
    app.openapi(routes.remove, remove)
  },
  tools,
  // On a server with no container runtime (the API test's) these answer the problem that says so
  samples: async () => ({
    create_template: { name: 'sample-template', image: 'alpine:3.24' },
    list_templates: {},
    get_template: { name: 'sample-template', wait: 0 },
    delete_template: { name: 'sample-template' },
  }),
}
