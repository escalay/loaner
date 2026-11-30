/**
 * Network: what each machine may reach (open, allowlist, off), changed while it runs, and what it was refused lately.
 * Each machine's driver enforces its rules (`drivers/`); the rules themselves are `drivers/policy.ts`.
 */
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi'
import { HAL_JSON, linksOf, LinksSchema, originOf, problemResponses, ProblemError } from '../../kit/index.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import type { Feature } from '../index.js'
import { id as machineParam, NetworkSchema, PATH as MACHINES } from '../machines/routes.js'
import { machineId } from '../machines/tools.js'
import type { Denial } from './network.js'
import type { NetworkPolicy } from '../../drivers/policy.js'

const TAG = 'Network'

const DenialSchema = z.object({
  at: z.string(),
  host: z.string(),
  port: z.number().int(),
  kind: z.enum(['tcp', 'udp']),
  why: z.string(),
  allow: z.string().openapi({ description: 'The change that lets it through.' }),
})

const route = createRoute({
  method: 'get',
  path: `${MACHINES}/{id}/network`,
  operationId: 'getNetwork',
  tags: [TAG],
  summary: 'Its network rules',
  description:
    'What the machine may reach, and the connections it was refused lately (the newest last), each with the change that would allow it. Inside the machine a refused connection only looks like a reset, so look here when a download or an API call fails. Change the rules with PATCH /api/v1/machines/{id} {"network": …}.',
  request: { params: z.object({ id: machineParam }) },
  responses: {
    200: {
      content: {
        [HAL_JSON]: {
          schema: z
            .object({
              network: NetworkSchema.extend({ allow: z.array(z.string()), deny: z.array(z.string()) }),
              denied: z.array(DenialSchema),
              _links: LinksSchema,
            })
            .openapi('MachineNetwork', { description: 'A machine’s network rules and what it was refused.' }),
        },
      },
      description: 'Its rules and refusals.',
    },
    ...problemResponses(401, 404),
  },
})

const describePolicy = (p: NetworkPolicy) =>
  p.mode === 'off'
    ? 'no network'
    : `${p.mode}${p.allow.length ? ` · allow ${p.allow.join(', ')}` : ''}${p.deny.length ? ` · deny ${p.deny.join(', ')}` : ''}`

const tools: McpTool[] = [
  mcpTool({
    name: 'get_network',
    title: 'A machine’s network',
    description:
      'What a machine may reach, and the connections it was refused lately with the change that would allow each. A refused connection looks like "connection reset" (wasm) or a 403 from its proxy (container) inside the machine: check here when a download or API call fails.',
    input: z.object({ machine: machineId }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: {
      name: 'network view',
      examples: [{ run: 'network view <machine>', about: 'Its rules and what was refused' }],
    },
    call: ({ machine }) => ({ path: `${MACHINES}/${encodeURIComponent(machine)}/network` }),
    summarize: (r: { network: NetworkPolicy; denied: Denial[] }) =>
      [
        `Network: ${describePolicy(r.network)}`,
        ...(r.denied.length
          ? [
              'Refused lately:',
              ...r.denied.map(
                (d) => `${d.at.slice(11, 19)} ${d.kind} ${d.host}:${d.port}: ${d.why}. To allow: ${d.allow}`,
              ),
            ]
          : ['Nothing refused lately.']),
      ].join('\n'),
  }),
  mcpTool({
    name: 'set_network',
    title: 'Change what a machine may reach',
    description:
      'Sets a running machine’s network rules, from its next connection: mode open (the internet, not the LAN) or allowlist (only what allow names), allow and deny rules like "github.com", "*.pypi.org", "10.0.0.0/8", "1.1.1.1:53".',
    input: z.object({
      machine: machineId,
      mode: z.enum(['open', 'allowlist']).describe('open or allowlist.'),
      allow: z.array(z.string()).optional().describe('What it may reach.'),
      deny: z.array(z.string()).optional().describe('What it may never reach.'),
    }),
    annotations: { openWorldHint: false },
    route: 'PATCH /api/v1/machines/{id}',
    cli: {
      name: 'network set',
      examples: [{ run: 'network set <machine> --mode allowlist --allow "*.github.com"', about: 'Only GitHub' }],
    },
    call: ({ machine, ...network }) => ({
      method: 'PATCH',
      path: `${MACHINES}/${encodeURIComponent(machine)}`,
      body: { network },
    }),
    summarize: (m: { id: string; network: NetworkPolicy }) => `${m.id} network: ${describePolicy(m.network)}`,
  }),
]

export const feature: Feature = {
  name: 'network',
  tag: { name: TAG, description: 'What each machine may reach, and what it was refused.' },
  migrations: [],
  register: async (app, { parts }) => {
    const handle: RouteHandler<typeof route> = async (c) => {
      const { id } = c.req.valid('param')
      const row = await parts.machines.row(id)
      if (!row) throw new ProblemError('not_found', { detail: `No machine ${id}. GET ${MACHINES} lists them.` })
      const network = JSON.parse(row.network) as NetworkPolicy
      return c.json(
        {
          network,
          denied: parts.machines.network.denialsOf(id),
          _links: linksOf(originOf(c), { self: `${MACHINES}/${id}/network`, machine: `${MACHINES}/${id}` }),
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
        body: JSON.stringify({
          name: 'network sample',
          memoryMiB: 256,
          network: { mode: 'allowlist', allow: ['deb.debian.org'] },
        }),
      })
    ).json()) as { id: string }
    return {
      get_network: { machine },
      set_network: { machine, mode: 'allowlist', allow: ['deb.debian.org', '*.github.com'] },
    }
  },
}
