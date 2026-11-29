/** Events: the feed of what happened to machines and commands, long-polled or followed over SSE. */
import { z, type RouteHandler } from '@hono/zod-openapi'
import { linksOf, originOf, pathWith } from '../../kit/index.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { applyWait, waitSeconds } from '../../kit/streams/index.js'
import { followEvents, resumeAfter, type AppEvent, type EventQuery } from '../../kit/events/index.js'
import type { Feature } from '../index.js'
import { EVENT_TYPES, PATH, routes, TAG } from './routes.js'

const eventLine = (e: AppEvent) => {
  const d = e.data as Record<string, unknown>
  const detail =
    e.type === 'machine.stopped'
      ? `${d.stopReason}: ${d.endReason}`
      : e.type === 'command.ended'
        ? `${d.state}${d.exitCode === null || d.exitCode === undefined ? '' : ` ${d.exitCode}`}`
        : e.type === 'command.started'
          ? String(d.cmd)
          : e.type === 'machine.expiring'
            ? `stops idle at ${d.expiresAt}`
            : ''
  return `#${e.seq} ${e.at} ${e.type} ${e.subject ?? ''}${detail ? ` · ${detail}` : ''}`
}

const typeFilter = z
  .array(z.enum(EVENT_TYPES))
  .optional()
  .describe('Only these types, e.g. ["command.ended", "machine.stopped"].')

const tools: McpTool[] = [
  mcpTool({
    name: 'wait_for_events',
    title: 'Wait for what happens next',
    description:
      'Events after `after` (0 for all kept): machines made, about to stop idle, stopped (with why), commands started and ended, network denials. With wait (up to 25 s) it answers the moment one happens. Call it again with the nextAfter it gave to follow along without missing anything.',
    input: z.object({
      after: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('Only events after this seq: 0, or the nextAfter the last call gave.'),
      machine: z.string().optional().describe('Only events about this machine or its commands.'),
      types: typeFilter,
      wait: z
        .number()
        .int()
        .min(0)
        .max(25)
        .optional()
        .describe('Seconds to wait for the next event when there is none yet.'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: {
      name: 'event list',
      examples: [
        { run: 'event list --after 0', about: 'Everything kept' },
        { run: 'event list --machine <machine> --wait 25', about: 'Wait for what happens to one machine' },
      ],
    },
    call: ({ types, ...query }) => ({ path: PATH, query: { ...query, type: types } }),
    summarize: (page: { events: AppEvent[]; nextAfter: number }) =>
      [
        ...(page.events.length ? page.events.map(eventLine) : ['(nothing new)']),
        `--- next: wait_for_events with after ${page.nextAfter} ---`,
      ].join('\n'),
  }),
]

export const feature: Feature = {
  name: 'events',
  tag: { name: TAG, description: 'What happened to machines and commands, in order.' },
  migrations: [],
  register: async (app, { parts }) => {
    const list: RouteHandler<typeof routes.list> = async (c) => {
      const query = c.req.valid('query')
      const filter: EventQuery = {
        after: query.after,
        scope: query.machine,
        types: query.type === undefined ? undefined : [query.type].flat(),
        limit: query.limit,
        // A made key reads its own machines' events, and those about no one in particular
        owner: parts.access.scope(c),
      }
      if ((c.req.header('accept') ?? '').includes('text/event-stream'))
        return followEvents(c, parts.events, { ...filter, after: resumeAfter(c, query.after) }) as never
      const seconds = waitSeconds(c, query.wait)
      applyWait(c, seconds)
      const page = await parts.events.read(filter, { waitSeconds: seconds, signal: c.req.raw.signal })
      return c.json(
        {
          events: page.events as never,
          nextAfter: page.nextAfter,
          _links: linksOf(originOf(c), {
            self: pathWith(PATH, { after: query.after, machine: query.machine }),
            next: pathWith(PATH, { after: page.nextAfter, machine: query.machine, wait: 25 }),
          }),
        },
        200,
      )
    }
    app.openapi(routes.list, list)
  },
  tools,
  samples: async () => ({ wait_for_events: { after: 0, types: ['machine.created'] } }),
}
