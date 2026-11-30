/**
 * A machine's port at a public URL: sharing one gives `<slug>.<host>`, an unguessable name (24 letters and digits),
 * and every request to that host is the port's, streamed to the server inside and back, before any auth: the URL
 * is the secret. Unsharing, or the machine ending, ends it. The host is PORTS_DOMAIN, or the API's own (on localhost
 * that needs nothing, since `*.localhost` is this machine; a deployment needs `*.<host>` in its DNS and certificate).
 */
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi'
import { and, eq } from 'drizzle-orm'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { linksOf, migrate, originOf, problemResponses, randomLetters, type Db } from '../../kit/index.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import type { MachinePool } from '../machines/pool.js'
import { id as machineParam, PATH as MACHINES } from '../machines/routes.js'
import { machineId } from '../machines/tools.js'

export const sharedPorts = sqliteTable('shared_ports', {
  slug: text('slug').primaryKey(),
  machineId: text('machine_id').notNull(),
  port: integer('port').notNull(),
  createdAt: text('created_at').notNull(),
})
export const SHARED_PORTS_MIGRATIONS = [
  'create table if not exists shared_ports (slug text primary key, machine_id text not null, port integer not null, created_at text not null); create unique index if not exists shared_ports_by_machine on shared_ports (machine_id, port)',
] as const

const SLUG = /^([a-z0-9]{24})\./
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

const shareRoute = createRoute({
  method: 'post',
  path: `${MACHINES}/{id}/ports/{port}/share`,
  operationId: 'sharePort',
  tags: ['Ports'],
  summary: 'Share a port at a public URL',
  description:
    'Gives the port an unguessable URL that anyone can open, in a browser or with curl: a web app, an API, a preview. The same port shared again answers the same URL. It ends with DELETE, or with the machine. The server inside must listen on 0.0.0.0 or 127.0.0.1.',
  request: { params: z.object({ id: machineParam, port: portParam }) },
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
    }),
    annotations: { openWorldHint: false },
    cli: { name: 'port share', examples: [{ run: 'port share <machine> --port 8000', about: 'Its public URL' }] },
    call: ({ machine, port }) => ({
      method: 'POST',
      path: `${MACHINES}/${encodeURIComponent(machine)}/ports/${port}/share`,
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

/** `http://<slug>.<host>`: PORTS_DOMAIN's, or the API's own (with its port). */
const urlOf = (origin: string, slug: string, domain: string | undefined) => {
  const { protocol, host } = new URL(origin)
  return `${protocol}//${slug}.${domain ?? host}`
}

export const registerSharing = async (
  // oxlint-disable-next-line typescript/no-explicit-any -- the app's OpenAPIHono with its own env types
  app: any,
  { db, pool, domain }: { db: Db; pool: MachinePool; domain?: string },
) => {
  await migrate(db, 'shared_ports', SHARED_PORTS_MIGRATIONS)
  const cardOf = (origin: string, row: typeof sharedPorts.$inferSelect) => ({
    url: urlOf(origin, row.slug, domain),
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
    const origin = originOf(c)
    const [existing] = await db
      .select()
      .from(sharedPorts)
      .where(and(eq(sharedPorts.machineId, id), eq(sharedPorts.port, port)))
    if (existing) return c.json(cardOf(origin, existing), 200)
    const row = { slug: randomLetters(24).toLowerCase(), machineId: id, port, createdAt: new Date().toISOString() }
    await db.insert(sharedPorts).values(row)
    return c.json(cardOf(origin, row), 201)
  }
  const unshare: RouteHandler<typeof unshareRoute> = async (c) => {
    const { id, port } = c.req.valid('param')
    await db.delete(sharedPorts).where(and(eq(sharedPorts.machineId, id), eq(sharedPorts.port, port)))
    return c.body(null, 204)
  }
  app.openapi(shareRoute, share)
  app.openapi(unshareRoute, unshare)
}

/**
 * Answers a request whose host is a shared port's (`<slug>.<host>`), or undefined for every other request: run before
 * the API, since the URL is the secret and nobody visiting it holds a key.
 */
export const sharedPortServer =
  ({ db, pool, domain }: { db: Db; pool: MachinePool; domain?: string }) =>
  async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url)
    const host = (request.headers.get('host') ?? url.host).toLowerCase()
    const slug = SLUG.exec(host)?.[1]
    if (!slug || (domain && host.split(':')[0] !== `${slug}.${domain}`)) return undefined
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
