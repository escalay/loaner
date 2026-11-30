/** The monitor routes as OpenAPI contracts: a machine's live numbers and its console log. */
import { createRoute, z } from '@hono/zod-openapi'
import { HAL_JSON, LinksSchema, problemResponses } from '../../kit/index.js'
import { readQuery, SliceSchema } from '../../kit/streams/index.js'
import { id as machineParam, PATH as MACHINES } from '../machines/routes.js'

export const TAG = 'Monitor'

const share = z.number().nullable()
export const StatsSchema = z
  .object({
    at: z.string(),
    uptimeSeconds: z.number().int().nullable(),
    kernel: z.string(),
    cpu: z.object({
      busy: share.openapi({ description: 'Share of all CPUs busy, 0 to 1.' }),
      perCpu: z.array(z.number()).nullable(),
      count: z.number().int(),
      load: z.object({ one: z.number(), five: z.number(), fifteen: z.number() }).nullable(),
      tasks: z.number().int().nullable(),
    }),
    memory: z
      .object({ totalBytes: z.number(), usedBytes: z.number(), availableBytes: z.number(), cachedBytes: z.number() })
      .nullable(),
    disks: z.array(
      z.object({ mount: z.string(), sizeBytes: z.number(), usedBytes: z.number(), availableBytes: z.number() }),
    ),
    network: z.object({
      rxBytesPerSecond: z.number().nullable(),
      txBytesPerSecond: z.number().nullable(),
      rxBytes: z.number(),
      txBytes: z.number(),
    }),
    processes: z
      .array(
        z.object({
          pid: z.number().int(),
          command: z.string(),
          cpu: share.openapi({ description: 'Share of one CPU (up to the CPU count).' }),
          memoryBytes: z.number(),
        }),
      )
      .openapi({ description: 'User processes, the busiest first.' }),
    _links: LinksSchema,
  })
  .openapi('MachineStats', { description: 'What a machine is doing right now: CPU, memory, disk, network, processes.' })

const ConsoleSliceSchema = SliceSchema.extend({ _links: LinksSchema }).openapi('ConsoleOutput', {
  description: 'A piece of a machine’s console log, read by byte offset.',
})
const wait = z.coerce
  .number()
  .int()
  .min(0)
  .max(25)
  .optional()
  .openapi({ description: 'Seconds to wait for new bytes (0 to 25).' })

export const routes = {
  stats: createRoute({
    method: 'get',
    path: `${MACHINES}/{id}/stats`,
    operationId: 'machineStats',
    tags: [TAG],
    summary: 'What it is doing',
    description:
      'CPU, memory, disk, network and its processes, busiest first: tells a stuck command from a busy one. The first call on a machine takes about a second (its rates need two reads). `Accept: text/event-stream` sends a `stats` event every `interval` seconds while it runs.',
    request: {
      params: z.object({ id: machineParam }),
      query: z.object({
        processes: z.coerce
          .number()
          .int()
          .min(0)
          .max(200)
          .optional()
          .openapi({ description: 'How many processes to list (default 20).' }),
        interval: z.coerce
          .number()
          .int()
          .min(1)
          .max(60)
          .optional()
          .openapi({ description: 'With text/event-stream: seconds between events (default 2).' }),
      }),
    },
    responses: {
      200: {
        description: 'Its numbers now.',
        content: {
          [HAL_JSON]: { schema: StatsSchema },
          'text/event-stream': {
            schema: z.string().openapi({ description: '`stats` events until the machine ends.' }),
          },
        },
      },
      ...problemResponses(401, 404, 410),
    },
  }),
  console: createRoute({
    method: 'get',
    path: `${MACHINES}/{id}/console`,
    operationId: 'readConsole',
    tags: [TAG],
    summary: 'Its console log',
    description:
      'Everything the machine’s console printed: the boot, kernel messages (out of memory, crashes), the console’s shell. Read by byte offset like a command’s output, follow it with `Accept: text/event-stream`, or fetch it whole with `Accept: text/plain`. Still readable after the machine ended.',
    request: { params: z.object({ id: machineParam }), query: z.object({ ...readQuery, wait }) },
    responses: {
      200: {
        description: 'The console log, as asked for.',
        content: {
          [HAL_JSON]: { schema: ConsoleSliceSchema },
          'text/event-stream': { schema: z.string() },
          'text/plain': { schema: z.string() },
        },
      },
      206: { description: 'The asked byte range.', content: { 'text/plain': { schema: z.string() } } },
      ...problemResponses(401, 404, 416),
    },
  }),
}
