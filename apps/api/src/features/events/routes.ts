/** The event feed as an OpenAPI contract: what happened to machines and commands, read after the last `seq` seen. */
import { createRoute, z } from '@hono/zod-openapi'
import { HAL_JSON, LinksSchema, problemResponses } from '../../kit/index.js'
import { waitQuery } from '../../kit/streams/index.js'

export const TAG = 'Events'
export const PATH = '/api/v1/events'

/** Every type the feed carries, so a filter with a typo is a 400 rather than an empty feed forever. */
export const EVENT_TYPES = [
  'machine.created',
  'machine.running',
  'machine.expiring',
  'machine.disk_low',
  'machine.stopping',
  'machine.stopped',
  'machine.forked',
  'machine.adopted',
  'command.started',
  'command.ended',
  'snapshot.saved',
  'port.opened',
  'network.denied',
  'webhook.disabled',
] as const

export const EventSchema = z
  .object({
    seq: z.number().int().openapi({ description: 'Its place in the feed: pass it back as `after` for newer ones.' }),
    id: z.string(),
    type: z.enum(EVENT_TYPES),
    subject: z.string().nullable().openapi({ description: 'The machine, command or snapshot it is about.' }),
    scope: z
      .string()
      .nullable()
      .openapi({ description: 'The machine it belongs to (a command’s events carry its machine).' }),
    data: z.record(z.string(), z.unknown()).openapi({
      description:
        'What changed: a stopped machine’s `stopReason`, an ended command’s `exitCode`, a fork’s copies with `savedMs` (saving the source) and `bootMs` (each copy’s boot)…',
    }),
    at: z.string(),
  })
  .openapi('Event', { description: 'One thing that happened.' })

const EventPageSchema = z
  .object({
    events: z.array(EventSchema),
    nextAfter: z.number().int().openapi({ description: 'Pass it as `after` next time: the feed resumes past it.' }),
    _links: LinksSchema,
  })
  .openapi('EventPage', { description: 'Events after `after`, oldest first.' })

export const routes = {
  list: createRoute({
    method: 'get',
    path: PATH,
    operationId: 'listEvents',
    tags: [TAG],
    summary: 'What happened',
    description:
      'Machines made, running, about to stop idle (`machine.expiring`), stopped and why; commands started and ended; snapshots, ports, network denials. Oldest first, after `after`. With `wait` it answers the moment the next one happens, so a loop of `after=nextAfter&wait=25` follows everything without missing one. `Accept: text/event-stream` streams them (each event’s `id` is its `seq`; reconnect with `Last-Event-ID`). Kept 7 days.',
    request: {
      query: z.object({
        after: z.coerce
          .number()
          .int()
          .min(0)
          .optional()
          .openapi({ description: 'Only events after this `seq` (0, or a `nextAfter`).' }),
        machine: z.string().optional().openapi({ description: 'Only events about this machine or its commands.' }),
        type: z
          .union([z.enum(EVENT_TYPES), z.array(z.enum(EVENT_TYPES))])
          .optional()
          .openapi({ description: 'Only these types; repeat it for more than one.' }),
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .openapi({ description: 'At most this many (default 100).' }),
        wait: waitQuery,
      }),
    },
    responses: {
      200: {
        description: 'Events after `after`.',
        content: {
          [HAL_JSON]: { schema: EventPageSchema },
          'text/event-stream': { schema: z.string().openapi({ description: 'Each event as it happens.' }) },
        },
      },
      ...problemResponses(400, 401),
    },
  }),
}
