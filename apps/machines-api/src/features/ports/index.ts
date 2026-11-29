/**
 * Ports: an HTTP request to a server running inside a machine (a dev server, an API under test), answered from
 * outside without opening any network to it: the request goes over the machine's own channel (`fetch` on its kernel).
 */
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi'
import { HAL_JSON, linksOf, originOf, problemResponses, ProblemError } from '../../kit/index.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import type { Feature } from '../index.js'
import { id as machineParam, PATH as MACHINES } from '../machines/routes.js'
import { machineId } from '../machines/tools.js'

const TAG = 'Ports'
/** An HTTP server any image has: unkernel's base busybox `nc`, answering "hello" to each request. */
export const SAMPLE_SERVER =
  "while true; do printf 'HTTP/1.0 200 OK\\r\\ncontent-type: text/plain\\r\\n\\r\\nhello\\n' | /run/kw-lower/bin/busybox nc -l -p 8000 >/dev/null; done"
const MAX_BODY = 256 * 1024
const TIMEOUT_MS = 20_000

const RequestSchema = z
  .object({
    method: z
      .enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'])
      .optional()
      .openapi({ description: 'Default GET.' }),
    path: z
      .string()
      .max(4096)
      .optional()
      .openapi({ description: 'The path and query, e.g. /api/health?full=1 (default /).' }),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.string().optional(),
  })
  .openapi('PortRequest', { description: 'An HTTP request for a server inside the machine.' })

const ResponseSchema = z
  .object({
    status: z.number().int(),
    headers: z.record(z.string(), z.string()),
    body: z.string(),
    truncated: z.boolean().openapi({ description: `True when the body was longer than ${MAX_BODY} bytes.` }),
    ms: z.number().int().openapi({ description: 'How long the server took.' }),
    _links: z.record(z.string(), z.unknown()),
  })
  .openapi('PortResponse', { description: 'What the server inside the machine answered.' })

const route = createRoute({
  method: 'post',
  path: `${MACHINES}/{id}/ports/{port}/fetch`,
  operationId: 'fetchPort',
  tags: [TAG],
  summary: 'Call a server in the machine',
  description:
    'Sends an HTTP request to a server listening on `port` inside the machine (on its localhost) and answers with its status, headers and body. Start the server first with run_command and timeoutSeconds 0.',
  request: {
    params: z.object({
      id: machineParam,
      port: z.coerce.number().int().min(1).max(65535).openapi({ description: 'The port it listens on, e.g. 8000.' }),
    }),
    body: { required: false, content: { 'application/json': { schema: RequestSchema } } },
  },
  responses: {
    200: { content: { [HAL_JSON]: { schema: ResponseSchema } }, description: 'The server’s answer.' },
    ...problemResponses(400, 401, 404, 409, 410),
  },
})

type Answer = z.infer<typeof ResponseSchema>
const tools: McpTool[] = [
  mcpTool({
    name: 'fetch_port',
    title: 'Call a server in a machine',
    description:
      'Sends an HTTP request to a server running inside a machine (e.g. a dev server you started on port 8000) and shows its answer. Start the server with run_command and timeoutSeconds 0 first.',
    input: z.object({
      machine: machineId,
      port: z.number().int().describe('The port the server listens on.'),
      path: z.string().optional().describe('Path and query (default /).'),
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']).optional().describe('Default GET.'),
      headers: z.record(z.string(), z.string()).optional().describe('Request headers.'),
      body: z.string().optional().describe('Request body.'),
    }),
    annotations: { openWorldHint: false },
    cli: {
      name: 'port fetch',
      examples: [{ run: 'port fetch <machine> --port 8000 --path /', about: 'GET a dev server' }],
    },
    call: ({ machine, port, ...body }) => ({
      method: 'POST',
      path: `${MACHINES}/${encodeURIComponent(machine)}/ports/${port}/fetch`,
      body,
    }),
    summarize: (a: Answer) =>
      [
        `HTTP ${a.status} in ${a.ms} ms`,
        `content-type: ${a.headers['content-type'] ?? 'none'}`,
        a.body + (a.truncated ? '\n(body cut)' : ''),
      ].join('\n'),
  }),
]

export const feature: Feature = {
  name: 'ports',
  tag: { name: TAG, description: 'Reach servers running inside a machine.' },
  migrations: [],
  register: async (app, { parts }) => {
    const handle: RouteHandler<typeof route> = async (c) => {
      const { id, port } = c.req.valid('param')
      const input = c.req.valid('json') ?? {}
      const kernel = await parts.machines.kernelOf(id)
      const path = input.path?.startsWith('/') ? input.path : `/${input.path ?? ''}`
      const started = Date.now()
      let response: Response
      try {
        response = await Promise.race([
          kernel.fetch(`http://localhost:${port}${path}`, {
            method: input.method ?? 'GET',
            headers: input.headers,
            body: input.body,
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error(`no answer in ${TIMEOUT_MS / 1000} s`)), TIMEOUT_MS),
          ),
        ])
      } catch (error) {
        const message = (error as Error).message
        throw new ProblemError('conflict', {
          detail: /refused|ECONNREFUSED/i.test(message)
            ? `Nothing listens on port ${port} inside ${id}. Start the server first (run_command with timeoutSeconds 0) and check its output.`
            : `The server on port ${port} did not answer: ${message}.`,
        })
      }
      const bytes = new Uint8Array(await response.arrayBuffer())
      return c.json(
        {
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: new TextDecoder().decode(bytes.subarray(0, MAX_BODY)),
          truncated: bytes.length > MAX_BODY,
          ms: Date.now() - started,
          _links: linksOf(originOf(c), { self: `${MACHINES}/${id}/ports/${port}/fetch`, machine: `${MACHINES}/${id}` }),
        },
        200,
      )
    }
    app.openapi(route, handle)
  },
  tools,
  samples: async (request) => {
    const { id: machine } = (await (
      await request('/api/v1/machines', {
        method: 'POST',
        body: JSON.stringify({ name: 'ports sample', memoryMiB: 256 }),
      })
    ).json()) as { id: string }
    // A tiny HTTP server on port 8000 from the base layer's busybox nc: no install needed
    await request(`/api/v1/machines/${machine}/commands`, {
      method: 'POST',
      body: JSON.stringify({ cmd: SAMPLE_SERVER, timeoutSeconds: 60, wait: 0 }),
    })
    await new Promise((resolve) => setTimeout(resolve, 800))
    return { fetch_port: { machine, port: 8000, path: '/' } }
  },
}
