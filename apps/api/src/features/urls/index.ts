/**
 * URLs: everything of yours that answers at a public address (artifacts, deployments, shared ports) in one list, and a
 * password on any of them. What serves each stays with its own feature; locks.ts stands in front of all three.
 */
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi'
import type { Context } from 'hono'
import {
  HAL_JSON,
  LinksSchema,
  linksOf,
  migrate,
  originOf,
  problemResponses,
  ProblemError,
  showOnce,
} from '../../kit/index.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { artifactsRepo } from '../artifacts/repo.js'
import { deploymentsRepo } from '../deployments/repo.js'
import type { Feature } from '../index.js'
import { portHosts, sharedPorts, shareUrl } from '../ports/share.js'
import { easyPassword, LOCKS_MIGRATIONS, PASSWORD_HEADER } from './locks.js'

const PATH = '/api/v1/urls'
const TAG = 'URLs'
export const PasswordSchema = z
  .string()
  .min(4)
  .max(200)
  .openapi({ description: 'What opens it. People share it by voice or message, so make it unlike any other password.' })

const UrlSchema = z
  .object({
    name: z.string().openapi({ description: 'The part of the address that is its own.' }),
    url: z.string(),
    kind: z.enum(['artifact', 'deployment', 'port']),
    title: z.string(),
    locked: z.boolean().openapi({ description: 'Whether it asks for a password.' }),
  })
  .openapi('PublicUrl', { description: 'Something that answers at a public address.' })
const params = z.object({
  name: z
    .string()
    .min(1)
    .max(40)
    .openapi({ description: 'The artifact’s or deployment’s name, or a shared port’s: the first part of its host.' }),
})
const ok = <Schema extends z.ZodTypeAny>(description: string, schema: Schema) => ({
  content: { [HAL_JSON]: { schema } },
  description,
})
const LockedSchema = UrlSchema.extend({
  password: z.string().optional().openapi({ description: 'Only when Loaner made it up, and only in this answer.' }),
  _links: LinksSchema,
}).openapi('LockedUrl', { description: 'A URL after its password was set.' })

const routes = {
  list: createRoute({
    method: 'get',
    path: PATH,
    operationId: 'listUrls',
    tags: [TAG],
    summary: 'Everything you have online',
    description:
      'Your artifacts, deployments and shared ports that answer at a public URL, and which ask for a password.',
    responses: {
      200: ok(
        'Your URLs.',
        z
          .object({ count: z.number().int(), urls: z.array(UrlSchema), _links: LinksSchema })
          .openapi('PublicUrls', { description: 'What is online.' }),
      ),
      ...problemResponses(401),
    },
  }),
  lock: createRoute({
    method: 'put',
    path: `${PATH}/{name}/password`,
    operationId: 'setUrlPassword',
    tags: [TAG],
    summary: 'Put a password on a URL',
    description: `Whoever opens it is asked for the password first, and stays let in for 30 days on that browser. A script sends it in the \`${PASSWORD_HEADER}\` header. With no \`password\`, Loaner makes one up and answers it once. Setting a new one asks everyone again. The app behind it needs no change. People invited to an artifact come in with their own links.`,
    request: {
      params,
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z
              .object({ password: PasswordSchema.optional() })
              .openapi('UrlPasswordInput', { description: 'The password, or nothing to have one made up.' }),
          },
        },
      },
    },
    responses: { 200: ok('Locked.', LockedSchema), ...problemResponses(400, 401, 404) },
  }),
  unlock: createRoute({
    method: 'delete',
    path: `${PATH}/{name}/password`,
    operationId: 'removeUrlPassword',
    tags: [TAG],
    summary: 'Take the password off',
    description: 'Anyone with the URL can open it again.',
    request: { params },
    responses: { 204: { description: 'Open.' }, ...problemResponses(401, 404) },
  }),
}

type Url = z.infer<typeof UrlSchema>
/** What people paste: a whole URL, or only its name. */
const nameIn = (value: string) =>
  value
    .trim()
    .replace(/^https?:\/\//, '')
    .split('/')[0]!
const urlInput = z
  .string()
  .describe('The name of an artifact or deployment, or the name list_urls shows for a shared port.')

const tools: McpTool[] = [
  mcpTool({
    name: 'list_urls',
    title: 'Everything online',
    description: 'Every public URL of yours: artifacts, deployments and shared ports, and which ask for a password.',
    input: z.object({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'url list', examples: [{ run: 'url list', about: 'What is online, and what is locked' }] },
    call: () => ({ path: PATH }),
    summarize: (r: { urls: Url[] }) =>
      r.urls
        .map(
          (u) =>
            `${u.name} · ${u.kind} · ${u.title} · ${u.locked ? 'password' : 'open to anyone with the URL'} · ${u.url}`,
        )
        .join('\n') || 'Nothing is online.',
  }),
  mcpTool({
    name: 'lock_url',
    title: 'Put a password on a URL',
    description:
      'Asks whoever opens an artifact, a deployed app or a shared port for a password first; the app needs no change. Leave password out and Loaner makes up one that is easy to read out, shown once. A new one asks everyone again. publish_artifact, deploy_app and share_port take a password too, so something private is never open, not even for a moment.',
    input: z.object({
      name: urlInput,
      password: z.string().optional().describe('At least 4 characters; leave out to have one made up.'),
    }),
    annotations: { idempotentHint: true, openWorldHint: false },
    cli: { name: 'url lock', examples: [{ run: 'url lock team-lunch', about: 'Make a password up and lock it' }] },
    call: ({ name, ...body }) => ({
      method: 'PUT',
      path: `${PATH}/${encodeURIComponent(nameIn(name))}/password`,
      body,
    }),
    summarize: (u: Url & { password?: string }) =>
      `${u.url} asks for a password now.${u.password ? ` It is: ${u.password} (shown once; give it to the user).` : ''}`,
  }),
  mcpTool({
    name: 'unlock_url',
    title: 'Take a password off',
    description: 'Opens a URL to anyone who has it again. Only when the user asks.',
    input: z.object({ name: urlInput }),
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    cli: { name: 'url unlock', examples: [{ run: 'url unlock team-lunch --yes', about: 'No password any more' }] },
    call: ({ name }) => ({ method: 'DELETE', path: `${PATH}/${encodeURIComponent(nameIn(name))}/password` }),
    summarize: () => 'It opens without a password now.',
  }),
]

export const feature: Feature = {
  name: 'urls',
  tag: { name: TAG, description: 'Everything of yours at a public address, and a password on any of it.' },
  migrations: LOCKS_MIGRATIONS,
  register: async (app, { db, env, flags, parts }) => {
    await migrate(db, 'urls', LOCKS_MIGRATIONS)
    const hosts = portHosts({ template: env.PORTS_HOST, domain: env.PORTS_DOMAIN })
    const { access, locks } = parts

    /** What this caller has online, in the order of the list. */
    const online = async (c: Context): Promise<Url[]> => {
      const scope = access.scope(c)
      const locked = await locks.names()
      const urlOf = (name: string) => shareUrl(originOf(c), name, hosts, env.PUBLIC_HOST)
      const artifacts = (await flags.isOn('artifacts', {}))
        ? await artifactsRepo(db).list({ ...(scope === undefined ? {} : { owner: scope }), limit: 10_000 })
        : []
      const deployed = (await deploymentsRepo(db).list(scope)).filter((row) => row.slug)
      const names = new Set(deployed.map((row) => row.slug))
      const ports = (await db.select().from(sharedPorts)).filter((row) => !names.has(row.slug))
      const machines = await Promise.all(ports.map((row) => parts.machines.row(row.machineId)))
      return [
        ...artifacts.map((row) => ({ name: row.name, kind: 'artifact' as const, title: row.title })),
        ...deployed.map((row) => ({ name: row.slug!, kind: 'deployment' as const, title: row.framework ?? 'app' })),
        ...ports.flatMap((row, index) => {
          const machine = machines[index]
          return machine?.status === 'running' && access.canSee(c, machine.owner)
            ? [{ name: row.slug, kind: 'port' as const, title: `port ${row.port} of ${machine.name ?? machine.id}` }]
            : []
        }),
      ].map((one) => ({ ...one, url: urlOf(one.name), locked: locked.has(one.name) }))
    }
    /** One of them, by its name or by the whole first part of its host. */
    const mine = async (c: Context, given: string) => {
      const found = (await online(c)).find((one) => one.name === given || new URL(one.url).host === given)
      if (!found)
        throw new ProblemError('not_found', {
          detail: `Nothing of yours is online as "${given}": GET ${PATH} lists what is.`,
        })
      return found
    }

    const list: RouteHandler<typeof routes.list> = async (c) => {
      const urls = await online(c)
      return c.json({ count: urls.length, urls, _links: linksOf(originOf(c), { self: PATH }) }, 200)
    }
    const lock: RouteHandler<typeof routes.lock> = async (c) => {
      const found = await mine(c, c.req.valid('param').name)
      const given = c.req.valid('json').password
      const password = given ?? easyPassword()
      await locks.set(found.name, password)
      c.header('cache-control', 'no-store')
      if (!given)
        showOnce(
          c,
          `Put a password on ${found.url} with this Idempotency-Key; it was shown once, in that answer. Lost it? Set another.`,
        )
      return c.json(
        {
          ...found,
          locked: true,
          ...(given ? {} : { password }),
          _links: linksOf(originOf(c), { self: `${PATH}/${found.name}/password`, urls: PATH }),
        },
        200,
      )
    }
    const unlock: RouteHandler<typeof routes.unlock> = async (c) => {
      await locks.remove((await mine(c, c.req.valid('param').name)).name)
      return c.body(null, 204)
    }
    app.openapi(routes.list, list)
    app.openapi(routes.lock, lock)
    app.openapi(routes.unlock, unlock)
  },
  tools,
  samples: async (request) => {
    const made = await request('/api/v1/artifacts', {
      method: 'POST',
      body: JSON.stringify({ files: [{ path: 'index.html', content: '<title>Locked</title>' }] }),
    })
    const { name } = (await made.json()) as { name: string }
    return { list_urls: {}, lock_url: { name }, unlock_url: { name } }
  },
}
