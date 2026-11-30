/**
 * Updates (docs/updates.md): the version running, the newest release, the daily check and automatic updates, and
 * asking for an update. Only a caller that reaches everything (the admin key) sees or changes them.
 */
import { z } from '@hono/zod-openapi'
import { linksOf, originOf, ProblemError } from '../../kit/index.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { callerOf } from '../access/access.js'
import type { Feature } from '../index.js'
import { PATH, routes, TAG } from './routes.js'
import type { Updates } from './updates.js'

type View = ReturnType<Updates['view']>

const line = (u: View) =>
  [
    `Loaner ${u.current}${u.latest ? `; newest ${u.latest.version}${u.newer ? ' (newer)' : ''}` : '; not checked yet'}`,
    `updates here: ${u.how}${u.status ? `; last run ${u.status.state} (${u.status.from} → ${u.status.to})` : ''}`,
  ].join('\n')

const tools: McpTool[] = [
  mcpTool({
    name: 'get_updates',
    title: 'Updates',
    description:
      'The Loaner version running, the newest release the last check named, and how an update happens here (needs a key that reaches everything).',
    input: z.object({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'update status', examples: [{ run: 'update status', about: 'What runs and what is newest' }] },
    call: () => ({ path: PATH }),
    summarize: line,
  }),
  mcpTool({
    name: 'update_loaner',
    title: 'Update Loaner',
    description:
      'Asks for an update to a newer Loaner version (the newest known when version is left out). The updater checks the release’s signature, starts it, and puts the old one back if it doesn’t come up; follow with get_updates.',
    input: z.object({ version: z.string().optional().describe('The version to move to, as 1.2.3.') }),
    annotations: { destructiveHint: false, openWorldHint: true },
    cli: { name: 'update apply', examples: [{ run: 'update apply --version 0.3.0', about: 'Move to 0.3.0' }] },
    call: (body) => ({ method: 'POST', path: `${PATH}/requests`, body }),
    summarize: (u: View) => `${line(u)}\nAsked. get_updates shows how it goes; the server restarts on the way.`,
  }),
]

export const feature: Feature = {
  name: 'updates',
  tag: { name: TAG, description: 'The version running, the newest one, and moving to it.' },
  migrations: [],
  register: async (app, { parts }) => {
    const owner = (c: Parameters<typeof originOf>[0]) => {
      if (!parts.access.seesAll(callerOf(c)))
        throw new ProblemError('forbidden', { detail: 'Updates need a key that reaches everything (ADMIN_KEY).' })
      return parts.updates
    }
    const body = (c: Parameters<typeof originOf>[0], updates: Updates) => ({
      ...updates.view(),
      _links: linksOf(originOf(c), { self: PATH, check: `${PATH}/check`, requests: `${PATH}/requests` }),
    })
    app.openapi(routes.updates, (c) => c.json(body(c, owner(c)), 200))
    app.openapi(routes.check, async (c) => {
      const updates = owner(c)
      await updates.check().catch((error: unknown) => {
        throw new ProblemError('upstream', {
          detail: `The check for a newer version failed: ${error instanceof Error ? error.message : String(error)}. The daily check tries again by itself; LOANER_UPDATE_URL sets another address.`,
          headers: { 'Retry-After': '30' },
        })
      })
      return c.json(body(c, updates), 200)
    })
    app.openapi(routes.change, (c) => {
      const updates = owner(c)
      updates.change(c.req.valid('json'))
      return c.json(body(c, updates), 200)
    })
    app.openapi(routes.request, async (c) => {
      const updates = owner(c)
      const given = (await c.req.json().catch(() => ({}))) as { version?: unknown }
      await updates.request(typeof given.version === 'string' ? given.version : undefined)
      return c.json(body(c, updates), 202)
    })
  },
  tools,
  samples: async () => ({ get_updates: {}, update_loaner: { version: '9.9.9' } }),
}
