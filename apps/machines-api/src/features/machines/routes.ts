/** The machines routes as OpenAPI contracts: paths, parameters, bodies and answers. */
import { createRoute, z } from '@hono/zod-openapi'
import { STOP_REASONS } from './schema.js'
import { cursorQuery, HAL_JSON, limitQuery, LinksSchema, pageSchema, problemResponses } from '../../kit/index.js'

export const PATH = '/api/v1/machines'
export const TAG = 'Machines'

export const MachineSchema = z
  .object({
    id: z.string().openapi({ example: 'mch_0mhz3k2bqtxyzabcdefgh' }),
    name: z.string().nullable(),
    status: z.enum(['booting', 'running', 'stopped', 'lost']).openapi({
      description:
        '`running`: use it. `stopped`: deleted or idle too long. `lost`: it crashed or the server restarted (`endReason` says which); make a new one.',
    }),
    distro: z.string().openapi({ example: 'debian' }),
    memoryMiB: z.number().int(),
    cpus: z.number().int(),
    fromSnapshot: z.string().nullable().openapi({ description: 'The snapshot it started from, if any.' }),
    createdAt: z.string(),
    lastActiveAt: z.string(),
    expiresAt: z
      .string()
      .nullable()
      .openapi({ description: 'When it stops if nothing uses it; every call that touches it moves this on.' }),
    endedAt: z.string().nullable(),
    stopReason: z.enum(STOP_REASONS).nullable().openapi({
      description:
        'Why it ended: `requested` (deleted), `idle` (unused past `ttlMinutes`), `boot_failed`, `crashed`, `server_restart`, `server_shutdown`.',
    }),
    endReason: z.string().nullable().openapi({ description: 'The same, in words.' }),
    memory: z
      .object({ totalMiB: z.number(), availableMiB: z.number() })
      .optional()
      .openapi({ description: 'Guest memory right now (on a single machine’s answer while it runs).' }),
    _links: LinksSchema,
  })
  .openapi('Machine', { description: 'A Linux machine (aarch64, its own kernel) that commands run on.' })

const MachinePageSchema = pageSchema('MachinePage', 'machines', MachineSchema, 'Machines, the newest first.')

const MachineInputSchema = z
  .object({
    name: z.string().max(80).optional().openapi({ description: 'A label for people; machines are found by id.' }),
    distro: z
      .enum(['debian', 'alpine'])
      .optional()
      .openapi({ description: 'Debian 13 (default; apt) or Alpine 3.24 (apk, smaller).' }),
    memoryMiB: z.number().int().min(128).max(16384).optional().openapi({ description: 'Guest memory (default 1024).' }),
    cpus: z
      .number()
      .int()
      .min(1)
      .max(4)
      .optional()
      .openapi({ description: 'CPUs (default 1; more helps parallel builds).' }),
    ttlMinutes: z
      .number()
      .int()
      .min(1)
      .max(1440)
      .optional()
      .openapi({ description: 'Stop it after this long idle (default 120).' }),
    fromSnapshot: z.string().optional().openapi({
      description:
        'Start as a copy of this snapshot (GET /api/v1/snapshots), with its files and installed tools; its distro, memory and CPUs come with it.',
    }),
  })
  .openapi('MachineInput', { description: 'What a new machine is like. Every field is optional.' })

export const id = z
  .string()
  .min(1)
  .max(80)
  .openapi({ description: 'The machine’s id, from list_machines or create_machine.' })
const ok = <Schema extends z.ZodTypeAny>(description: string, schema: Schema) => ({
  content: { [HAL_JSON]: { schema } },
  description,
})

export const routes = {
  list: createRoute({
    method: 'get',
    path: PATH,
    operationId: 'listMachines',
    tags: [TAG],
    summary: 'Machines',
    description: 'Every machine, the newest first, a page at a time. `status=running` keeps the ones you can use.',
    request: {
      query: z.object({
        status: z
          .enum(['booting', 'running', 'stopped', 'lost'])
          .optional()
          .openapi({ description: 'Only machines in this state; `running` are the ones you can use.' }),
        limit: limitQuery({ fallback: 50, max: 100 }),
        cursor: cursorQuery,
      }),
    },
    responses: { 200: ok('A page of machines.', MachinePageSchema), ...problemResponses(400, 401) },
  }),
  get: createRoute({
    method: 'get',
    path: `${PATH}/{id}`,
    operationId: 'getMachine',
    tags: [TAG],
    summary: 'One machine',
    description: 'A machine: its status, why it ended if it did, and its guest memory while it runs.',
    request: { params: z.object({ id }) },
    responses: { 200: ok('The machine.', MachineSchema), ...problemResponses(401, 404) },
  }),
  create: createRoute({
    method: 'post',
    path: PATH,
    operationId: 'createMachine',
    tags: [TAG],
    summary: 'Make a machine',
    description:
      'Boots a fresh Linux machine (about half a second), or a copy of a snapshot. Answers 201 once it is ready for commands.',
    request: { body: { required: false, content: { 'application/json': { schema: MachineInputSchema } } } },
    responses: { 201: ok('The machine, running.', MachineSchema), ...problemResponses(400, 401, 404, 429, 503) },
  }),
  remove: createRoute({
    method: 'delete',
    path: `${PATH}/{id}`,
    operationId: 'deleteMachine',
    tags: [TAG],
    summary: 'Delete a machine',
    description: 'Powers the machine off. Commands still running on it end as `lost`; its files go with it.',
    request: { params: z.object({ id }) },
    responses: { 200: ok('The machine, stopped.', MachineSchema), ...problemResponses(401, 404) },
  }),
}
