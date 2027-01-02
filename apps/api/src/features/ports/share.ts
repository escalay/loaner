/**
 * A machine's port at a public URL: sharing one gives `<slug>.<host>`, an unguessable name (24 letters and digits) that
 * is itself the secret, and a deployment gives its port its own name in the slug's place (`focus.<host>`). Every
 * request to that host is the port's, streamed to the server inside and back, before any auth. Unsharing, or the
 * machine ending, ends it. The host comes from PORTS_HOST (`{slug}-ports.example.com`), PORTS_DOMAIN
 * (`{slug}.<domain>`) or the API's own host (`{slug}.<host>`; on localhost that needs nothing, since `*.localhost` is
 * this machine). A proxy in front asks TLS_ASK before it gets a certificate for one.
 */
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi'
import type { MiddlewareHandler } from 'hono'
import { and, eq, ne } from 'drizzle-orm'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { linksOf, migrate, originOf, problemResponses, randomLetters, type Db } from '../../kit/index.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import type { MachinePool } from '../machines/pool.js'
import { id as machineParam, PATH as MACHINES } from '../machines/routes.js'
import { machineId } from '../machines/tools.js'
import { PASSWORD_HEADER, withoutPass, type Locks } from '../urls/locks.js'

export const sharedPorts = sqliteTable('shared_ports', {
  slug: text('slug').primaryKey(),
  machineId: text('machine_id').notNull(),
  port: integer('port').notNull(),
  createdAt: text('created_at').notNull(),
})
export const SHARED_PORTS_MIGRATIONS = [
  'create table if not exists shared_ports (slug text primary key, machine_id text not null, port integer not null, created_at text not null); create unique index if not exists shared_ports_by_machine on shared_ports (machine_id, port)',
] as const

/** What a proxy with on-demand certificates (Caddy's `ask`) calls with `?domain=`: 200 only for a shared port's host. */
export const TLS_ASK = '/api/ports/tls-ask'

const SLUG = /^[a-z0-9]{24}$/
/** Names a deployment can't take: they would pass for Loaner's own pages. */
export const RESERVED_NAMES = new Set([
  'admin',
  'api',
  'auth',
  'billing',
  'login',
  'loaner',
  'mail',
  'root',
  'security',
  'status',
  'support',
  'www',
])
/**
 * A name a share can have instead of a slug: a DNS label of 3 to 40 characters that never looks like a slug (it has a
 * dash, or is under 24 characters) and isn't reserved.
 */
export const isShareName = (label: string) =>
  /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(label) &&
  (label.includes('-') || label.length < 24) &&
  !RESERVED_NAMES.has(label)

/** Where shared ports live, as one host template with `{slug}` in it, read both ways. */
export const portHosts = ({ template, domain }: { template?: string; domain?: string }) => {
  const own = !template && !domain
  const pattern = (template ?? (domain ? `{slug}.${domain}` : '{slug}.')).toLowerCase()
  const parts = pattern.split('{slug}')
  if (parts.length !== 2)
    throw new Error(`PORTS_HOST must hold {slug} once, like {slug}-ports.example.com (it is ${template})`)
  const [before, after] = parts as [string, string]
  return {
    /** The host a slug is shared at: with no domain set, `<slug>.` and the API's own host (its port included). */
    hostOf: (slug: string, apiHost: string) => `${before}${slug}${after}${own ? apiHost : ''}`,
    /**
     * The slug or name a host names, or undefined when it isn't a shared port's. With no domain set any `<slug>.<host>`
     * is one, unless `apiHost` pins which host it must be under; a name there must sit under `apiHost`, or `localhost`.
     */
    slugOf: (host: string, apiHost?: string) => {
      const whole = host.toLowerCase().replace(/:\d+$/, '')
      if (!whole.startsWith(before)) return undefined
      const tail = whole.slice(before.length)
      const end = own ? tail.indexOf('.') : tail.length - after.length
      if (end <= 0 || (!own && !tail.endsWith(after))) return undefined
      const label = tail.slice(0, end)
      const rest = tail.slice(end)
      if (SLUG.test(label)) {
        if (!own) return label
        if (apiHost !== undefined) return rest === `.${apiHost.replace(/:\d+$/, '')}` ? label : undefined
        return rest.length > 1 ? label : undefined
      }
      if (!isShareName(label)) return undefined
      if (!own) return label
      return rest === `.${(apiHost ?? 'localhost').replace(/:\d+$/, '')}` ? label : undefined
    },
  }
}
export type PortHosts = ReturnType<typeof portHosts>
/** Hop-by-hop headers, which belong to one connection and never cross a proxy. */
const HOP = ['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'proxy-connection', 'host']

const portParam = z.coerce
  .number()
  .int()
  .min(1)
  .max(65535)
  .openapi({ description: 'The port it listens on, e.g. 8000.' })

const SharedSchema = z
  .object({
    url: z.string().openapi({ description: 'Anyone with it reaches the port: share it as you would a password.' }),
    lasts: z.string().openapi({ description: 'How long the URL works.' }),
    port: z.number().int(),
    machineId: z.string(),
    createdAt: z.string(),
    _links: z.record(z.string(), z.unknown()),
  })
  .openapi('SharedPort', { description: 'A port of a machine at a public URL.' })

/** A JSON content type over an empty body is a call with no options, as it was before there were any. */
const emptyIsNone: MiddlewareHandler = async (c, next) => {
  if (!(await c.req.raw.clone().text())) {
    const headers = new Headers(c.req.raw.headers)
    headers.delete('content-type')
    c.req.raw = new Request(c.req.raw.url, { method: c.req.method, headers })
  }
  await next()
}

const shareRoute = createRoute({
  method: 'post',
  path: `${MACHINES}/{id}/ports/{port}/share`,
  operationId: 'sharePort',
  tags: ['Ports'],
  middleware: [emptyIsNone] as const,
  summary: 'Share a port at a public URL',
  description:
    'Gives the port an unguessable URL that anyone can open, in a browser or with curl: a web app, an API, a preview. The same port shared again answers the same URL. It ends with DELETE, or with the machine. The server inside must listen on 0.0.0.0 or 127.0.0.1.',
  request: {
    params: z.object({ id: machineParam, port: portParam }),
    body: {
      required: false,
      content: {
        'application/json': {
          schema: z
            .object({
              password: z
                .string()
                .min(4)
                .max(200)
                .optional()
                .openapi({ description: 'Ask whoever opens it for this password.' }),
            })
            .openapi('SharePortInput', { description: 'How to share it.' }),
        },
      },
    },
  },
  responses: {
    200: { content: { 'application/hal+json': { schema: SharedSchema } }, description: 'Shared already.' },
    201: { content: { 'application/hal+json': { schema: SharedSchema } }, description: 'Shared.' },
    ...problemResponses(401, 404, 410),
  },
})

const unshareRoute = createRoute({
  method: 'delete',
  path: `${MACHINES}/{id}/ports/{port}/share`,
  operationId: 'unsharePort',
  tags: ['Ports'],
  summary: 'Stop sharing a port',
  description: 'Its URL stops answering at once.',
  request: { params: z.object({ id: machineParam, port: portParam }) },
  responses: { 204: { description: 'No longer shared.' }, ...problemResponses(401, 404) },
})

export const shareTools: McpTool[] = [
  mcpTool({
    name: 'share_port',
    title: 'Share a port at a public URL',
    description:
      'Gives a server inside a machine a public URL anyone can open (a browser, curl, a webhook sender): for a preview, a demo, or a callback. Start the server first (run_command with timeoutSeconds 0, then wait_for_port), bound to 0.0.0.0.',
    input: z.object({
      machine: machineId,
      port: z.number().int().min(1).max(65535).describe('The port it listens on.'),
      password: z.string().optional().describe('Ask whoever opens it for this password.'),
    }),
    annotations: { openWorldHint: false },
    cli: { name: 'port share', examples: [{ run: 'port share <machine> --port 8000', about: 'Its public URL' }] },
    call: ({ machine, port, password }) => ({
      method: 'POST',
      path: `${MACHINES}/${encodeURIComponent(machine)}/ports/${port}/share`,
      body: password === undefined ? {} : { password },
    }),
    summarize: (shared: { url: string; port: number }) =>
      `Port ${shared.port} is at ${shared.url} (anyone with this URL reaches it; unshare_port ends it).`,
  }),
  mcpTool({
    name: 'unshare_port',
    title: 'Stop sharing a port',
    description: 'Ends a port’s public URL at once.',
    input: z.object({
      machine: machineId,
      port: z.number().int().min(1).max(65535).describe('The port that was shared.'),
    }),
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    cli: { name: 'port unshare', examples: [{ run: 'port unshare <machine> --port 8000', about: 'End its URL' }] },
    call: ({ machine, port }) => ({
      method: 'DELETE',
      path: `${MACHINES}/${encodeURIComponent(machine)}/ports/${port}/share`,
    }),
    summarize: () => 'No longer shared: its URL answers 404 now.',
  }),
]

/**
 * A shared port's URL: under PUBLIC_HOST over https when the server has one, whichever way the API was called (straight
 * to the container, or in-process over MCP); else on the scheme and host the API was reached by.
 */
const urlOf = (origin: string, slug: string, hosts: PortHosts, publicHost?: string) => {
  if (publicHost && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(publicHost))
    return `https://${hosts.hostOf(slug, publicHost)}`
  const { protocol, host } = new URL(origin)
  return `${protocol}//${hosts.hostOf(slug, host)}`
}

/** The share of a machine's port: the one it has, or a new one with an unguessable slug. */
export const sharePort = async (
  db: Db,
  machineId: string,
  port: number,
  /** Runs with the new slug before it answers anyone: where a password goes on. */
  before?: (slug: string) => Promise<void>,
) => {
  const [existing] = await db
    .select()
    .from(sharedPorts)
    .where(and(eq(sharedPorts.machineId, machineId), eq(sharedPorts.port, port)))
  if (existing) return { row: existing, made: false }
  const row = { slug: randomLetters(24).toLowerCase(), machineId, port, createdAt: new Date().toISOString() }
  await before?.(row.slug)
  await db.insert(sharedPorts).values(row)
  return { row, made: true }
}

/**
 * Points a name at a machine's port, moving it from wherever it pointed in one write; any other share of that port
 * ends, so the port has one URL.
 */
export const shareAs = async (db: Db, name: string, machineId: string, port: number) => {
  await db
    .delete(sharedPorts)
    .where(and(eq(sharedPorts.machineId, machineId), eq(sharedPorts.port, port), ne(sharedPorts.slug, name)))
  await db
    .insert(sharedPorts)
    .values({ slug: name, machineId, port, createdAt: new Date().toISOString() })
    .onConflictDoUpdate({ target: sharedPorts.slug, set: { machineId, port } })
  return name
}

/** Ends a name's share, wherever it points. */
export const unshareName = (db: Db, name: string) => db.delete(sharedPorts).where(eq(sharedPorts.slug, name))

/** The public URL of a share, as a visitor reaches it. */
export const shareUrl = (origin: string, slug: string, hosts: PortHosts, publicHost?: string) =>
  urlOf(origin, slug, hosts, publicHost)

export const registerSharing = async (
  // oxlint-disable-next-line typescript/no-explicit-any -- the app's OpenAPIHono with its own env types
  app: any,
  {
    db,
    pool,
    hosts,
    publicHost,
    locks,
  }: { db: Db; pool: MachinePool; hosts: PortHosts; publicHost?: string; locks: Pick<Locks, 'set' | 'remove'> },
) => {
  await migrate(db, 'shared_ports', SHARED_PORTS_MIGRATIONS)
  const cardOf = (origin: string, row: typeof sharedPorts.$inferSelect) => ({
    url: urlOf(origin, row.slug, hosts, publicHost),
    lasts: 'until DELETE on _links.unshare (unshare_port) or the machine ending; it never expires on its own',
    port: row.port,
    machineId: row.machineId,
    createdAt: row.createdAt,
    _links: linksOf(origin, {
      self: `${MACHINES}/${row.machineId}/ports/${row.port}/share`,
      unshare: `${MACHINES}/${row.machineId}/ports/${row.port}/share`,
      machine: `${MACHINES}/${row.machineId}`,
    }),
  })

  const share: RouteHandler<typeof shareRoute> = async (c) => {
    const { id, port } = c.req.valid('param')
    await pool.guestOf(id)
    const password = c.req.valid('json')?.password
    const { row, made } = await sharePort(db, id, port, password ? (slug) => locks.set(slug, password) : undefined)
    if (!made && password) await locks.set(row.slug, password)
    return c.json(cardOf(originOf(c), row), made ? 201 : 200)
  }
  const unshare: RouteHandler<typeof unshareRoute> = async (c) => {
    const { id, port } = c.req.valid('param')
    const ended = await db
      .delete(sharedPorts)
      .where(and(eq(sharedPorts.machineId, id), eq(sharedPorts.port, port)))
      .returning({ slug: sharedPorts.slug })
    for (const { slug } of ended) await locks.remove(slug)
    return c.body(null, 204)
  }
  app.openapi(shareRoute, share)
  app.openapi(unshareRoute, unshare)
}

/**
 * Answers TLS_ASK: 200 when `domain` is the host of a port shared now, else 404, so a proxy never asks a certificate
 * authority for a name nobody shared. With no domain set, the host must sit under `publicHost`.
 */
export const tlsAsk =
  ({
    db,
    hosts,
    publicHost,
    alsoServed,
  }: {
    db: Db
    hosts: PortHosts
    publicHost?: string
    /** Whether something other than a port answers at this name (an artifact). */
    alsoServed?: (slug: string) => Promise<boolean>
  }) =>
  async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url)
    if (url.pathname !== TLS_ASK) return undefined
    const slug = hosts.slugOf(url.searchParams.get('domain') ?? '', publicHost ?? '')
    const [row] = slug ? await db.select().from(sharedPorts).where(eq(sharedPorts.slug, slug)) : []
    const served = Boolean(row) || Boolean(slug && (await alsoServed?.(slug)))
    return new Response(null, { status: served ? 200 : 404 })
  }

/**
 * Answers a request whose host is a shared port's, or undefined for every other request: run before the API, since
 * the URL is the secret and nobody visiting it holds a key.
 */
export const sharedPortServer =
  ({ db, pool, hosts, publicHost }: { db: Db; pool: MachinePool; hosts: PortHosts; publicHost?: string }) =>
  async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url)
    const host = (request.headers.get('host') ?? url.host).toLowerCase()
    // A name with no domain set sits under localhost, or under the public host
    const slug = hosts.slugOf(host) ?? (publicHost ? hosts.slugOf(host, publicHost) : undefined)
    if (!slug) return undefined
    const text = (status: number, body: string) =>
      new Response(`${body}\n`, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } })
    const [row] = await db.select().from(sharedPorts).where(eq(sharedPorts.slug, slug))
    if (!row) return text(404, 'Nothing is shared here: the port was unshared, or its machine ended.')
    let guest: Awaited<ReturnType<MachinePool['guestOf']>>
    try {
      // Serving it counts as using the machine, so a shared preview keeps it from stopping idle
      guest = await pool.guestOf(row.machineId)
    } catch {
      await db.delete(sharedPorts).where(eq(sharedPorts.machineId, row.machineId))
      return text(404, 'Nothing is shared here: its machine ended.')
    }
    const headers = new Headers(request.headers)
    for (const name of HOP) headers.delete(name)
    // The password is between the visitor and Loaner
    headers.delete(PASSWORD_HEADER)
    const cookies = withoutPass(headers.get('cookie') ?? '')
    if (cookies) headers.set('cookie', cookies)
    else headers.delete('cookie')
    // What the visitor asked for: a proxy in front (Coolify's) has said its scheme already
    headers.set('x-forwarded-host', host)
    if (!headers.has('x-forwarded-proto')) headers.set('x-forwarded-proto', url.protocol.replace(':', ''))
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD'
    try {
      const answer = await guest.fetch(`http://localhost:${row.port}${url.pathname}${url.search}`, {
        method: request.method,
        headers,
        ...(hasBody ? { body: new Uint8Array(await request.arrayBuffer()) } : {}),
      })
      const back = new Headers(answer.headers)
      for (const name of HOP) back.delete(name)
      return new Response(answer.body, { status: answer.status, statusText: answer.statusText, headers: back })
    } catch (error) {
      return text(
        502,
        /refused|ECONNREFUSED/i.test((error as Error).message)
          ? `Nothing listens on port ${row.port} in the machine right now.`
          : `The server on port ${row.port} did not answer: ${(error as Error).message}`,
      )
    }
  }
