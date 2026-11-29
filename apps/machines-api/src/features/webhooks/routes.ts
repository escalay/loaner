/** The webhooks routes as OpenAPI contracts: subscribe a URL to events, see its deliveries, test it. */
import { createRoute, z } from '@hono/zod-openapi'
import { HAL_JSON, LinksSchema, problemResponses } from '../../kit/index.js'
import { EVENT_TYPES } from '../events/routes.js'

export const TAG = 'Webhooks'
export const PATH = '/api/v1/webhooks'

export const WebhookSchema = z
  .object({
    id: z.string(),
    url: z.string(),
    types: z.array(z.string()).openapi({ description: 'The event types it gets; empty for all.' }),
    active: z
      .boolean()
      .openapi({ description: 'False once it failed too often; POST …/test checks it, re-create it to start again.' }),
    failures: z.number().int().openapi({ description: 'Deliveries in a row that failed every attempt.' }),
    createdAt: z.string(),
    disabledAt: z.string().nullable(),
    _links: LinksSchema,
  })
  .openapi('Webhook', { description: 'A URL that gets events as signed POSTs.' })

const CreatedSchema = WebhookSchema.extend({
  secret: z.string().openapi({
    description:
      'Shown this once. Check each delivery with it: `webhook-signature` is `v1,` + base64 HMAC-SHA256 of `<webhook-id>.<webhook-timestamp>.<body>`, keyed with the base64 after `whsec_` (Standard Webhooks).',
  }),
}).openapi('WebhookCreated', { description: 'The new webhook, and its secret, shown once.' })

const DeliverySchema = z
  .object({
    id: z.string(),
    eventId: z.string(),
    type: z.string(),
    status: z.enum(['pending', 'delivered', 'failed']),
    attempt: z.number().int(),
    nextAt: z.string().nullable().openapi({ description: 'When it is tried again, while pending.' }),
    responseStatus: z.number().int().nullable(),
    lastError: z.string().nullable(),
    createdAt: z.string(),
    deliveredAt: z.string().nullable(),
  })
  .openapi('WebhookDelivery', { description: 'One event sent, or being sent, to a webhook.' })

const id = z.string().min(1).max(80).openapi({ description: 'The webhook’s id (whk_…).' })
const ok = <Schema extends z.ZodTypeAny>(description: string, schema: Schema) => ({
  content: { [HAL_JSON]: { schema } },
  description,
})

export const routes = {
  create: createRoute({
    method: 'post',
    path: PATH,
    operationId: 'createWebhook',
    tags: [TAG],
    summary: 'Subscribe a URL',
    description:
      'Posts each event of the given types to `url` as JSON `{type, timestamp, data}`, signed (Standard Webhooks), within seconds of it happening. A delivery that fails is tried 8 times over about a day; a URL whose deliveries keep failing is switched off (`webhook.disabled` event).',
    request: {
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z
              .object({
                url: z.url().max(2000).openapi({ description: 'Where events are posted (https in production).' }),
                types: z
                  .array(z.enum(EVENT_TYPES))
                  .optional()
                  .openapi({ description: 'Only these types (default all).' }),
              })
              .openapi('WebhookInput', { description: 'Where to post, and which events.' }),
          },
        },
      },
    },
    responses: {
      201: ok('The webhook and its secret, shown once.', CreatedSchema),
      ...problemResponses(400, 401, 409),
    },
  }),
  list: createRoute({
    method: 'get',
    path: PATH,
    operationId: 'listWebhooks',
    tags: [TAG],
    summary: 'Webhooks',
    description: 'Every webhook, the newest first, without secrets.',
    responses: {
      200: ok(
        'The webhooks.',
        z
          .object({ webhooks: z.array(WebhookSchema), _links: LinksSchema })
          .openapi('WebhookList', { description: 'The webhooks.' }),
      ),
      ...problemResponses(401),
    },
  }),
  get: createRoute({
    method: 'get',
    path: `${PATH}/{id}`,
    operationId: 'getWebhook',
    tags: [TAG],
    summary: 'One webhook',
    description: 'A webhook and whether it is still on.',
    request: { params: z.object({ id }) },
    responses: { 200: ok('The webhook.', WebhookSchema), ...problemResponses(401, 404) },
  }),
  deliveries: createRoute({
    method: 'get',
    path: `${PATH}/{id}/deliveries`,
    operationId: 'listWebhookDeliveries',
    tags: [TAG],
    summary: 'Its deliveries',
    description: 'The last 50 events sent to it: delivered, still being tried (with when next), or failed (with why).',
    request: { params: z.object({ id }) },
    responses: {
      200: ok(
        'Its deliveries, the newest first.',
        z
          .object({ deliveries: z.array(DeliverySchema), _links: LinksSchema })
          .openapi('WebhookDeliveries', { description: 'Deliveries.' }),
      ),
      ...problemResponses(401, 404),
    },
  }),
  test: createRoute({
    method: 'post',
    path: `${PATH}/{id}/test`,
    operationId: 'testWebhook',
    tags: [TAG],
    summary: 'Send a test event',
    description: 'Posts a `webhook.test` event to it now; its deliveries show how the receiver answered.',
    request: { params: z.object({ id }) },
    responses: { 202: ok('Sent; read its deliveries for the answer.', DeliverySchema), ...problemResponses(401, 404) },
  }),
  remove: createRoute({
    method: 'delete',
    path: `${PATH}/{id}`,
    operationId: 'deleteWebhook',
    tags: [TAG],
    summary: 'Delete a webhook',
    description: 'Stops posting to it, and drops its deliveries.',
    request: { params: z.object({ id }) },
    responses: { 204: { description: 'Gone.' }, ...problemResponses(401, 404) },
  }),
}
