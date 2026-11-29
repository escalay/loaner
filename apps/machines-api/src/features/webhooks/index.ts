/** Webhooks: events posted to a URL, signed and retried (the webhooks part), behind the `webhooks` switch. */
import { z, type RouteHandler } from '@hono/zod-openapi'
import { linksOf, originOf, ProblemError, showOnce } from '../../kit/index.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import type { WebhookRow } from '../../kit/webhooks/index.js'
import { EVENT_TYPES } from '../events/routes.js'
import type { Feature } from '../index.js'
import { PATH, routes, TAG } from './routes.js'

type Card = { id: string; url: string; types: string[]; active: boolean; failures: number }
const line = (w: Card) =>
  `${w.id} → ${w.url} · ${w.types.length ? w.types.join(', ') : 'every event'}${w.active ? '' : ` · OFF after ${w.failures} failed deliveries`}`

const tools: McpTool[] = [
  mcpTool({
    name: 'create_webhook',
    title: 'Post events to a URL',
    description:
      'Subscribes a URL to events (machines stopping, commands ending…): each is POSTed as signed JSON within seconds. Answers its secret once, to check signatures. For a script or service to hear about work as it ends; an agent can follow events itself with wait_for_events.',
    input: z.object({
      url: z.string().describe('Where events are posted.'),
      types: z.array(z.enum(EVENT_TYPES)).optional().describe('Only these types (default every event).'),
    }),
    annotations: { openWorldHint: true, idempotentHint: false },
    cli: {
      name: 'webhook create',
      examples: [
        { run: 'webhook create --url https://example.com/hook --types command.ended', about: 'Hear when commands end' },
      ],
    },
    call: (body) => ({ method: 'POST', path: PATH, body }),
    summarize: (w: Card & { secret: string }) =>
      `Made: ${line(w)}\nSecret (shown this once; keep it to check webhook-signature): ${w.secret}`,
  }),
  mcpTool({
    name: 'list_webhooks',
    title: 'Webhooks',
    description: 'Every webhook, and whether it is still on.',
    input: z.object({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'webhook list', examples: [{ run: 'webhook list', about: 'Where events go' }] },
    call: () => ({ path: PATH }),
    summarize: (r: { webhooks: Card[] }) => r.webhooks.map(line).join('\n') || 'No webhooks. create_webhook adds one.',
  }),
  mcpTool({
    name: 'webhook_deliveries',
    title: 'A webhook’s deliveries',
    description: 'The last events sent to a webhook: delivered, still being tried (and when next), or failed with why.',
    input: z.object({ id: z.string().describe('The webhook’s id (whk_…).') }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'webhook deliveries', examples: [{ run: 'webhook deliveries <id>', about: 'What it was sent' }] },
    call: ({ id }) => ({ path: `${PATH}/${encodeURIComponent(id)}/deliveries` }),
    summarize: (r: {
      deliveries: {
        type: string
        status: string
        attempt: number
        responseStatus: number | null
        lastError: string | null
        nextAt: string | null
      }[]
    }) =>
      r.deliveries
        .map(
          (d) =>
            `${d.type}: ${d.status} after ${d.attempt} attempt(s)${d.responseStatus ? ` · HTTP ${d.responseStatus}` : ''}${d.lastError ? ` · ${d.lastError}` : ''}${d.nextAt ? ` · next ${d.nextAt}` : ''}`,
        )
        .join('\n') || 'Nothing sent yet.',
  }),
  mcpTool({
    name: 'delete_webhook',
    title: 'Delete a webhook',
    description: 'Stops posting events to a URL.',
    input: z.object({ id: z.string().describe('The webhook’s id (whk_…).') }),
    annotations: { destructiveHint: true, openWorldHint: false },
    cli: { name: 'webhook delete', examples: [{ run: 'webhook delete <id> --yes', about: 'Stop posting to it' }] },
    call: ({ id }) => ({ method: 'DELETE', path: `${PATH}/${encodeURIComponent(id)}` }),
    summarize: () => 'Deleted.',
  }),
]

export const feature: Feature = {
  name: 'webhooks',
  switch: 'webhooks',
  tag: { name: TAG, description: 'Events posted to your URLs, signed and retried.' },
  migrations: [],
  register: async (app, { parts }) => {
    const { webhooks } = parts
    // Deliveries that were due while the server was down go out now, and again each minute (a retry a stop cut short);
    // delivered and failed ones older than a week go once an hour
    await webhooks.sweep()
    let sweeps = 0
    setInterval(() => {
      void webhooks.sweep()
      if (++sweeps % 60 === 0) void webhooks.prune()
    }, 60_000).unref()
    const cardOf = (origin: string, row: WebhookRow) => ({
      id: row.id,
      url: row.url,
      types: webhooks.typesOf(row),
      active: !row.disabledAt,
      failures: row.failures,
      createdAt: row.createdAt,
      disabledAt: row.disabledAt,
      _links: linksOf(origin, {
        self: `${PATH}/${row.id}`,
        deliveries: `${PATH}/${row.id}/deliveries`,
        test: `${PATH}/${row.id}/test`,
      }),
    })
    const found = async (id: string) => {
      const row = await webhooks.get(id)
      if (!row) throw new ProblemError('not_found', { detail: `No webhook ${id}. GET ${PATH} lists them.` })
      return row
    }

    const create: RouteHandler<typeof routes.create> = async (c) => {
      const { url, types } = c.req.valid('json')
      const { webhook, secret } = await webhooks.subscribe({ url, types, owner: parts.access.ownerFor(c) })
      showOnce(
        c,
        `This Idempotency-Key already made webhook ${webhook.id} for ${url} (GET ${PATH}/${webhook.id}). Its secret was shown once, in that answer. Lost it? Delete the webhook and make another with a new Idempotency-Key.`,
      )
      return c.json({ ...cardOf(originOf(c), webhook), secret }, 201, {
        location: `${PATH}/${webhook.id}`,
        'cache-control': 'no-store',
      })
    }
    const list: RouteHandler<typeof routes.list> = async (c) =>
      c.json(
        {
          webhooks: (await webhooks.list(parts.access.scope(c))).map((row) => cardOf(originOf(c), row)),
          _links: linksOf(originOf(c), { self: PATH }),
        },
        200,
      )
    const get: RouteHandler<typeof routes.get> = async (c) =>
      c.json(cardOf(originOf(c), await found(c.req.valid('param').id)), 200)
    const deliveries: RouteHandler<typeof routes.deliveries> = async (c) => {
      const { id } = c.req.valid('param')
      await found(id)
      const rows = await webhooks.deliveries(id)
      return c.json(
        {
          deliveries: rows.map(({ body: _body, webhookId: _webhook, ...row }) => row),
          _links: linksOf(originOf(c), { self: `${PATH}/${id}/deliveries`, webhook: `${PATH}/${id}` }),
        },
        200,
      )
    }
    const test: RouteHandler<typeof routes.test> = async (c) => {
      const { id } = c.req.valid('param')
      await found(id)
      const { body: _body, webhookId: _webhook, ...delivery } = (await webhooks.test(id))!
      return c.json(delivery, 202, { location: `${PATH}/${id}/deliveries` })
    }
    const remove: RouteHandler<typeof routes.remove> = async (c) => {
      const { id } = c.req.valid('param')
      await found(id)
      await webhooks.remove(id)
      return c.body(null, 204)
    }
    app.openapi(routes.create, create)
    app.openapi(routes.list, list)
    app.openapi(routes.get, get)
    app.openapi(routes.deliveries, deliveries)
    app.openapi(routes.test, test)
    app.openapi(routes.remove, remove)
  },
  tools,
  samples: async (request) => {
    const { id } = (await (
      await request(PATH, {
        method: 'POST',
        body: JSON.stringify({ url: 'http://127.0.0.1:9/sample', types: ['machine.stopped'] }),
      })
    ).json()) as { id: string }
    const { id: doomed } = (await (
      await request(PATH, { method: 'POST', body: JSON.stringify({ url: 'http://127.0.0.1:9/doomed' }) })
    ).json()) as {
      id: string
    }
    return {
      create_webhook: { url: 'http://127.0.0.1:9/tool', types: ['command.ended'] },
      list_webhooks: {},
      webhook_deliveries: { id },
      delete_webhook: { id: doomed },
    }
  },
}
