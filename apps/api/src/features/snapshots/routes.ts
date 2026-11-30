/** The snapshots routes as OpenAPI contracts. */
import { createRoute, z } from '@hono/zod-openapi'
import { cursorQuery, HAL_JSON, limitQuery, LinksSchema, pageSchema, problemResponses } from '../../kit/index.js'
import { id as machineParam, PATH as MACHINES } from '../machines/routes.js'

export const PATH = '/api/v1/snapshots'
export const TAG = 'Snapshots'

export const SnapshotSchema = z
  .object({
    id: z.string().openapi({ example: 'snp_0mhz3k2bqtxyzabcdefgh' }),
    name: z.string(),
    machineId: z.string().openapi({ description: 'The machine it was saved from.' }),
    distro: z.string(),
    memoryMiB: z.number().int(),
    cpus: z.number().int(),
    bytes: z.number().int().openapi({ description: 'Its size on the server.' }),
    createdAt: z.string(),
    _links: LinksSchema,
  })
  .openapi('Snapshot', {
    description: 'A saved machine: new machines can start as copies of it, with its files and installed tools.',
  })

const SnapshotPageSchema = pageSchema('SnapshotPage', 'snapshots', SnapshotSchema, 'Snapshots, the newest first.')
const id = z.string().min(1).max(80).openapi({ description: 'The snapshot’s id.' })
const ok = <Schema extends z.ZodTypeAny>(description: string, schema: Schema) => ({
  content: { [HAL_JSON]: { schema } },
  description,
})

export const routes = {
  save: createRoute({
    method: 'post',
    path: `${MACHINES}/{id}/snapshots`,
    operationId: 'saveSnapshot',
    tags: [TAG],
    summary: 'Save a machine',
    description:
      'Saves a running machine as it is now (files, installed tools, running programs). The machine keeps running. POST /api/v1/machines with fromSnapshot starts copies of it.',
    request: {
      params: z.object({ id: machineParam }),
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z
              .object({
                name: z.string().min(1).max(80).openapi({ description: 'What it is.', example: 'python-and-git' }),
              })
              .openapi('SnapshotInput', { description: 'A name for the snapshot.' }),
          },
        },
      },
    },
    responses: { 201: ok('The snapshot.', SnapshotSchema), ...problemResponses(400, 401, 404, 409, 410) },
  }),
  list: createRoute({
    method: 'get',
    path: PATH,
    operationId: 'listSnapshots',
    tags: [TAG],
    summary: 'Snapshots',
    description: 'Saved machines, the newest first.',
    request: { query: z.object({ limit: limitQuery({ fallback: 50, max: 100 }), cursor: cursorQuery }) },
    responses: { 200: ok('A page of snapshots.', SnapshotPageSchema), ...problemResponses(400, 401) },
  }),
  remove: createRoute({
    method: 'delete',
    path: `${PATH}/{id}`,
    operationId: 'deleteSnapshot',
    tags: [TAG],
    summary: 'Delete a snapshot',
    description: 'Deletes a snapshot for good. Machines already started from it keep running.',
    request: { params: z.object({ id }) },
    responses: { 204: { description: 'Deleted.' }, ...problemResponses(401, 404) },
  }),
}
