/**
 * Ports: an HTTP request to a server running inside a machine (a dev server, an API under test), answered from
 * outside without opening any network to it: the request goes over the machine's own channel (`fetch` on its guest).
 */
import { GUEST_PROXY } from '../../drivers/index.js'
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi'
import { HAL_JSON, LinksSchema, linksOf, originOf, problemResponses, ProblemError } from '../../kit/index.js'
import { applyWait, waitQuery, waitSeconds } from '../../kit/streams/index.js'
import { LISTENING_SH, parseListening, type Listener } from './listening.js'
import { portHosts, registerSharing, SHARED_PORTS_MIGRATIONS, shareTools } from './share.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import type { Feature } from '../index.js'
import { id as machineParam, PATH as MACHINES } from '../machines/routes.js'
import { machineId } from '../machines/tools.js'

const TAG = 'Ports'
/** An HTTP server every machine can run with nothing installed (perl is in each image), answering "hello". */
export const SAMPLE_SERVER =
  'perl -MIO::Socket::INET -e \'my $s = IO::Socket::INET->new(LocalAddr => "0.0.0.0", LocalPort => 8000, Listen => 5, ReuseAddr => 1) or die $!; while (my $c = $s->accept) { sysread $c, my $r, 4096; print $c "HTTP/1.0 200 OK\\r\\ncontent-type: text/plain\\r\\n\\r\\nhello\\n"; close $c }\''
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

const port = z.coerce.number().int().min(1).max(65535).openapi({ description: 'The port, e.g. 8000.' })
const ListenerSchema = z.object({
  port: z.number().int(),
  address: z
    .string()
    .openapi({ description: '`0.0.0.0` or `::` (everywhere), `127.0.0.1`, or the machine’s own address.' }),
  reachable: z.boolean().openapi({
    description:
      'Whether fetch_port reaches it: a server bound only to the machine’s address (10.0.2.15) is not; bind it to 0.0.0.0.',
  }),
  pid: z.number().int().nullable(),
  command: z.string().nullable(),
})
const listRoute = createRoute({
  method: 'get',
  path: `${MACHINES}/{id}/ports`,
  operationId: 'listPorts',
  tags: [TAG],
  summary: 'Ports it listens on',
  description:
    'Every TCP port a server listens on inside the machine, with the process and whether fetch_port reaches it.',
  request: { params: z.object({ id: machineParam }) },
  responses: {
    200: {
      content: {
        [HAL_JSON]: {
          schema: z
            .object({ ports: z.array(ListenerSchema), _links: LinksSchema })
            .openapi('Ports', { description: 'The ports servers listen on.' }),
        },
      },
      description: 'Its listening ports.',
    },
    ...problemResponses(401, 404, 410),
  },
})
const waitRoute = createRoute({
  method: 'get',
  path: `${MACHINES}/{id}/ports/{port}`,
  operationId: 'waitForPort',
  tags: [TAG],
  summary: 'Wait for a port to open',
  description:
    'Whether a server listens on `port` (inside the machine, on its localhost). With `wait` it answers the moment one does, so a server you just started is ready to fetch_port: no polling.',
  request: { params: z.object({ id: machineParam, port }), query: z.object({ wait: waitQuery }) },
  responses: {
    200: {
      content: {
        [HAL_JSON]: {
          schema: z
            .object({
              port: z.number().int(),
              listening: z.boolean(),
              waitedMs: z.number().int(),
              hint: z.string().optional().openapi({ description: 'What to check when it is not listening.' }),
              _links: LinksSchema,
            })
            .openapi('PortState', { description: 'Whether something listens on the port.' }),
        },
      },
      description: 'Whether it listens.',
    },
    ...problemResponses(400, 401, 404, 410),
  },
})
const POLL_MS = 250

type Answer = z.infer<typeof ResponseSchema>
const tools: McpTool[] = [
  mcpTool({
    name: 'wait_for_port',
    title: 'Wait for a server to be ready',
    description:
      'Waits (up to 25 s) until a server listens on a port inside a machine, and answers the moment it does. Call it after starting a server with run_command (timeoutSeconds 0, wait 0), before fetch_port.',
    input: z.object({
      machine: machineId,
      port: z.number().int().min(1).max(65535).describe('The port the server will listen on.'),
      wait: z.number().int().min(0).max(25).optional().describe('Seconds to wait (default 20).'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: {
      name: 'port wait',
      examples: [{ run: 'port wait <machine> --port 8000', about: 'Until the dev server is up' }],
    },
    call: ({ machine, port, wait }) => ({
      path: `${MACHINES}/${encodeURIComponent(machine)}/ports/${port}`,
      query: { wait: wait ?? 20 },
    }),
    summarize: (s: { port: number; listening: boolean; waitedMs: number; hint?: string }) =>
      s.listening
        ? `Port ${s.port} is listening (after ${s.waitedMs} ms). fetch_port reaches it.`
        : `Nothing listens on port ${s.port} after ${Math.round(s.waitedMs / 1000)} s. ${s.hint ?? ''}`,
  }),
  mcpTool({
    name: 'list_ports',
    title: 'Ports a machine listens on',
    description:
      'Every TCP port a server listens on inside a machine, which process holds it, and whether fetch_port reaches it.',
    input: z.object({ machine: machineId }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'port list', examples: [{ run: 'port list <machine>', about: 'What servers listen' }] },
    call: ({ machine }) => ({ path: `${MACHINES}/${encodeURIComponent(machine)}/ports` }),
    summarize: (r: { ports: Listener[] }) =>
      r.ports.length
        ? r.ports
            .map(
              (p) =>
                `${p.port} on ${p.address}${p.command ? ` · ${p.command} (pid ${p.pid})` : ''}${p.reachable ? '' : ' · not reachable: bind it to 0.0.0.0'}`,
            )
            .join('\n')
        : 'Nothing listens. Start a server with run_command (timeoutSeconds 0).',
  }),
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
  migrations: SHARED_PORTS_MIGRATIONS,
  register: async (app, { db, env, parts }) => {
    await registerSharing(app, {
      db,
      pool: parts.machines,
      hosts: portHosts({ template: env.PORTS_HOST, domain: env.PORTS_DOMAIN }),
      publicHost: env.PUBLIC_HOST,
      locks: parts.locks,
    })
    const handle: RouteHandler<typeof route> = async (c) => {
      const { id, port } = c.req.valid('param')
      const input = c.req.valid('json') ?? {}
      const guest = await parts.machines.guestOf(id)
      const path = input.path?.startsWith('/') ? input.path : `/${input.path ?? ''}`
      const started = Date.now()
      let response: Response
      try {
        response = await Promise.race([
          guest.fetch(`http://localhost:${port}${path}`, {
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

    const list: RouteHandler<typeof listRoute> = async (c) => {
      const { id } = c.req.valid('param')
      const guest = await parts.machines.guestOf(id)
      const r = await guest.exec('/bin/sh', ['-c', LISTENING_SH], { user: 'root' })
      const row = await parts.machines.row(id)
      const proxied = row && parts.machines.capabilitiesOf(row.runtime).egress === 'proxy'
      return c.json(
        {
          // A proxy-egress machine's own proxy relay is the driver's, not one of the caller's servers
          ports: parseListening(r.stdout).filter(
            (one) => !proxied || one.port !== GUEST_PROXY.port || one.address !== GUEST_PROXY.address,
          ),
          _links: linksOf(originOf(c), { self: `${MACHINES}/${id}/ports`, machine: `${MACHINES}/${id}` }),
        },
        200,
      )
    }

    const wait: RouteHandler<typeof waitRoute> = async (c) => {
      const { id, port: number } = c.req.valid('param')
      const seconds = waitSeconds(c, c.req.valid('query').wait)
      applyWait(c, seconds)
      const guest = await parts.machines.guestOf(id)
      const started = Date.now()
      const deadline = started + seconds * 1000
      let attempts = 0
      let listening = false
      while (!listening) {
        attempts++
        listening = await guest
          .connect(number, { timeout: 2_000 })
          .then(async (socket) => (await socket.close().catch(() => undefined), true))
          .catch(() => false)
        if (listening || Date.now() + POLL_MS > deadline || c.req.raw.signal.aborted) break
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
      }
      // Only a port that opened while we waited is news for the feed
      if (listening && attempts > 1) await parts.events.emit('port.opened', { subject: id, data: { port: number } })
      const links = linksOf(originOf(c), {
        self: `${MACHINES}/${id}/ports/${number}`,
        fetch: `${MACHINES}/${id}/ports/${number}/fetch`,
        ports: `${MACHINES}/${id}/ports`,
      })
      if (listening) return c.json({ port: number, listening, waitedMs: Date.now() - started, _links: links }, 200)
      // Not reachable from here: say whether it listens elsewhere in the machine (bound to its own address only)
      const elsewhere = parseListening(
        (await guest.exec('/bin/sh', ['-c', LISTENING_SH], { user: 'root' })).stdout,
      ).find((p) => p.port === number)
      return c.json(
        {
          port: number,
          listening: false,
          waitedMs: Date.now() - started,
          hint: elsewhere
            ? `It listens on ${elsewhere.address} only, which fetch_port can’t reach: start it bound to 0.0.0.0 (e.g. --host 0.0.0.0).`
            : 'Check the server’s command output (get_command, read_output): it may still be starting, or have failed.',
          _links: links,
        },
        200,
      )
    }
    app.openapi(listRoute, list)
    app.openapi(waitRoute, wait)
  },
  tools: [...tools, ...shareTools],
  samples: async (request) => {
    const { id: machine } = (await (
      await request('/api/v1/machines', {
        method: 'POST',
        body: JSON.stringify({ name: 'ports sample', memoryMiB: 256 }),
      })
    ).json()) as { id: string }
    // A tiny HTTP server on port 8000, in perl: no install needed
    await request(`/api/v1/machines/${machine}/commands`, {
      method: 'POST',
      body: JSON.stringify({ cmd: SAMPLE_SERVER, timeoutSeconds: 60, wait: 0 }),
    })
    // Ready the moment it listens, however slow the machine
    await request(`/api/v1/machines/${machine}/ports/8000?wait=25`)
    return {
      fetch_port: { machine, port: 8000, path: '/' },
      wait_for_port: { machine, port: 8000, wait: 5 },
      list_ports: { machine },
      share_port: { machine, port: 8000 },
      unshare_port: { machine, port: 8000 },
    }
  },
}
