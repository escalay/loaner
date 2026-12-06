/**
 * Access: each made key reaches only its own machines (and their commands, files, snapshots, events, webhooks), and
 * its policy bounds what it may make. Registered before the features it guards, so its checks run first.
 */
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi'
import { eq } from 'drizzle-orm'
import type { Context, Next } from 'hono'
import {
  HAL_JSON,
  linksOf,
  LinksSchema,
  migrate,
  originOf,
  problemResponse,
  problemResponses,
  ProblemError,
  type Db,
} from '../../kit/index.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { webhooksTable } from '../../kit/webhooks/index.js'
import { commands } from '../commands/schema.js'
import type { Feature } from '../index.js'
import { NAMED_HEADER } from '../machines/named.js'
import { machines } from '../machines/schema.js'
import { snapshots } from '../snapshots/schema.js'
import { callerOf, type Access, type KeyPolicy } from './access.js'
import { ACCESS_MIGRATIONS } from './schema.js'

const TAG = 'Access'
const PATH = '/api/v1/key-policies'

const PolicySchema = z
  .object({
    keyName: z.string(),
    namePrefix: z
      .string()
      .nullable()
      .openapi({ description: 'Its machines are named with this start (`mcp-`); one with no name gets one.' }),
    maxMachines: z.number().int().nullable().openapi({ description: 'The most machines it runs at once.' }),
    maxTtlMinutes: z.number().int().nullable().openapi({ description: 'The longest idle time it may give a machine.' }),
    networkModes: z
      .array(z.string())
      .nullable()
      .openapi({ description: 'The network modes its machines may use (null: any).' }),
    _links: LinksSchema,
  })
  .openapi('KeyPolicy', { description: 'What a made key may do, beyond its scopes. Every field null: no limit.' })

const keyName = z.string().min(1).max(80).openapi({ description: 'The key’s name, as made with POST /api/keys.' })
const ok = <Schema extends z.ZodTypeAny>(description: string, schema: Schema) => ({
  content: { [HAL_JSON]: { schema } },
  description,
})

const routes = {
  get: createRoute({
    method: 'get',
    path: `${PATH}/{name}`,
    operationId: 'getKeyPolicy',
    tags: [TAG],
    summary: 'A key’s policy',
    description:
      'What a key made through the API may do: the names, number and idle time of its machines, their network.',
    request: { params: z.object({ name: keyName }) },
    responses: { 200: ok('Its policy.', PolicySchema), ...problemResponses(401, 403) },
  }),
  set: createRoute({
    method: 'put',
    path: `${PATH}/{name}`,
    operationId: 'setKeyPolicy',
    tags: [TAG],
    summary: 'Set a key’s policy',
    description:
      'Bounds what a made key may do, e.g. only machines named `mcp-…`, at most 3 at once. Fields left out stay as they are; null lifts a limit. Only a deployment key (API_KEYS) or the owner sets one. A key sees only its own machines either way.',
    request: {
      params: z.object({ name: keyName }),
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z
              .object({
                namePrefix: z
                  .string()
                  .regex(/^[a-z0-9][a-z0-9-]{0,30}$/)
                  .nullable()
                  .optional(),
                maxMachines: z.number().int().min(0).max(100).nullable().optional(),
                maxTtlMinutes: z.number().int().min(1).max(1440).nullable().optional(),
                networkModes: z
                  .array(z.enum(['off', 'open', 'allowlist']))
                  .nullable()
                  .optional(),
              })
              .openapi('KeyPolicyInput', { description: 'The limits to set.' }),
          },
        },
      },
    },
    responses: { 200: ok('Its policy now.', PolicySchema), ...problemResponses(400, 401, 403) },
  }),
}

const tools: McpTool[] = [
  mcpTool({
    name: 'set_key_policy',
    title: 'Limit a key',
    description:
      'Bounds what a key made with create_key may do: only machines named with namePrefix, at most maxMachines at once, idle time up to maxTtlMinutes, these network modes. For handing an agent a key of its own. A deployment key or the owner only.',
    input: z.object({
      name: z.string().describe('The key’s name.'),
      namePrefix: z.string().nullable().optional().describe('e.g. "mcp-"; null lifts it.'),
      maxMachines: z.number().int().nullable().optional().describe('The most machines at once; null lifts it.'),
      maxTtlMinutes: z.number().int().nullable().optional().describe('The longest idle time; null lifts it.'),
      networkModes: z
        .array(z.enum(['off', 'open', 'allowlist']))
        .nullable()
        .optional()
        .describe('Allowed network modes.'),
    }),
    annotations: { openWorldHint: false },
    cli: {
      name: 'key policy',
      examples: [{ run: 'key policy agent-1 --name-prefix mcp- --max-machines 3', about: 'A key for one agent' }],
    },
    call: ({ name, ...body }) => ({ method: 'PUT', path: `${PATH}/${encodeURIComponent(name)}`, body }),
    summarize: (p: KeyPolicy & { keyName: string }) =>
      `${p.keyName}: names ${p.namePrefix ? `${p.namePrefix}…` : 'any'} · ${p.maxMachines ?? 'any number of'} machines · idle up to ${p.maxTtlMinutes ?? 1440} min · network ${p.networkModes?.join('/') ?? 'any'}`,
  }),
]

/** A guarded path: the table its id is in, and what the thing is called in a 404. */
const GUARDED: Array<{
  pattern: string
  noun: string
  ownerOf: (db: Db, id: string) => Promise<{ owner: string | null } | undefined>
}> = [
  {
    pattern: '/api/v1/machines/:id',
    noun: 'machine',
    ownerOf: async (db, id) =>
      (await db.select({ owner: machines.owner }).from(machines).where(eq(machines.id, id)))[0],
  },
  {
    pattern: '/api/v1/commands/:id',
    noun: 'command',
    ownerOf: async (db, id) =>
      (await db.select({ owner: commands.owner }).from(commands).where(eq(commands.id, id)))[0],
  },
  {
    pattern: '/api/v1/snapshots/:id',
    noun: 'snapshot',
    ownerOf: async (db, id) =>
      (await db.select({ owner: snapshots.owner }).from(snapshots).where(eq(snapshots.id, id)))[0],
  },
  {
    pattern: '/api/v1/webhooks/:id',
    noun: 'webhook',
    ownerOf: async (db, id) =>
      (await db.select({ owner: webhooksTable.owner }).from(webhooksTable).where(eq(webhooksTable.id, id)))[0],
  },
]

const guard =
  (db: Db, access: Access, { noun, ownerOf }: (typeof GUARDED)[number]) =>
  async (c: Context, next: Next) => {
    if (access.seesAll(callerOf(c))) return next()
    const id = c.req.param('id')
    const row = id ? await ownerOf(db, id) : undefined
    // Someone else's reads as missing, so a key can't learn what others have: not even the id behind a name
    if (row && !access.canSee(c, row.owner))
      return problemResponse(c, 'not_found', {
        detail: `No ${noun} ${c.req.header(NAMED_HEADER) ?? id}. Your key sees only what it made: list them to find yours.`,
      })
    return next()
  }

export const feature: Feature = {
  name: 'access',
  tag: { name: TAG, description: 'Which machines a key reaches, and what it may make.' },
  migrations: ACCESS_MIGRATIONS,
  register: async (app, { db, parts }) => {
    await migrate(db, 'access', ACCESS_MIGRATIONS)
    const { access } = parts
    for (const guarded of GUARDED) {
      app.use(guarded.pattern, guard(db, access, guarded))
      app.use(`${guarded.pattern}/*`, guard(db, access, guarded))
    }
    const holder = (c: Context) => {
      if (!access.seesAll(callerOf(c)))
        throw new ProblemError('forbidden', {
          detail: 'Only a deployment key (API_KEYS) or the owner reads or sets key policies.',
        })
    }
    const card = (c: Context, name: string, policy: KeyPolicy | null) => ({
      keyName: name,
      ...(policy ?? { namePrefix: null, maxMachines: null, maxTtlMinutes: null, networkModes: null }),
      _links: linksOf(originOf(c), { self: `${PATH}/${name}`, keys: '/api/keys' }),
    })
    const get: RouteHandler<typeof routes.get> = async (c) => {
      holder(c)
      const { name } = c.req.valid('param')
      return c.json(card(c, name, await access.policy(name)), 200)
    }
    const set: RouteHandler<typeof routes.set> = async (c) => {
      holder(c)
      const { name } = c.req.valid('param')
      return c.json(card(c, name, await access.setPolicy(name, c.req.valid('json'))), 200)
    }
    app.openapi(routes.get, get)
    app.openapi(routes.set, set)
  },
  tools,
  samples: async () => ({ set_key_policy: { name: 'sample-agent', namePrefix: 'mcp-', maxMachines: 2 } }),
}
