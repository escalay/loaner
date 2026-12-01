/** `loaner logs <name>`: a deployment's build log and its app's log, or the app's followed as it prints. */
import { defineJob } from '../engine/job.js'

type Part = {
  command: string
  state: string
  exitCode: number | null
  lines: string
  _links: { follow?: { href: string } }
}

const headOf = (label: string, part: Part) =>
  `== ${label}: ${part.state}${part.exitCode !== null ? ` ${part.exitCode}` : ''} (${part.command})`

export const logs = defineJob({
  name: 'logs',
  summary: 'Read a deployment’s build and app logs, or follow its app',
  description:
    'Shows the last lines of each build step and of the running app, apart. --follow prints the app’s output as it comes, until Ctrl-C or the app ends.',
  args: {
    name: { type: 'string', description: 'The deployment’s name.', positional: true, required: true },
    of: { type: 'string', description: 'all, build or app.', default: 'all' },
    lines: { type: 'number', description: 'How many last lines of each (at most 1000).', default: 40 },
    follow: { type: 'boolean', description: 'Then print the app’s output as it comes.', default: false },
  },
  examples: [
    { run: 'logs docs-site', about: 'Its build and its app, the last 40 lines of each' },
    { run: 'logs docs-site --of build', about: 'Why a build failed' },
    { run: 'logs docs-site --follow', about: 'Watch the app, like tail -f' },
  ],
  run: async (ctx, { name, of, lines, follow }) => {
    const query = new URLSearchParams({ of: follow ? (of === 'build' ? 'all' : of) : of, lines: String(lines) })
    const response = await ctx.api('GET', `/api/v1/deployments/${encodeURIComponent(name)}/logs?${query}`)
    const json = (await response.json().catch(() => ({}))) as { build?: (Part & { step: string })[]; app?: Part | null }
    if (!response.ok) ctx.fail({ title: response.statusText || 'refused', ...json, status: response.status })
    if (ctx.jsonMode && !follow) return ctx.json(json)
    for (const part of json.build ?? []) ctx.print(`${headOf(part.step, part)}\n${part.lines}`)
    if (json.app) ctx.print(`${headOf('app', json.app)}\n${json.app.lines}`)
    if (!follow) return
    const from = json.app?._links.follow?.href
    if (!from) ctx.fail({ title: `${name} has no running app to follow yet`, status: 404 })
    const stream = await ctx.api('GET', from!, undefined, { accept: 'text/event-stream' })
    if (!stream.ok || !stream.body) ctx.fail({ title: 'Following its app was refused', status: stream.status })
    const decoder = new TextDecoder()
    let events = ''
    let line = ''
    for await (const chunk of stream.body as unknown as AsyncIterable<Uint8Array>) {
      events += decoder.decode(chunk, { stream: true })
      for (let end = events.indexOf('\n\n'); end >= 0; end = events.indexOf('\n\n')) {
        const event = events.slice(0, end)
        events = events.slice(end + 2)
        const kind = /^event: (\w+)/m.exec(event)?.[1]
        const data = JSON.parse(/^data: (.*)$/m.exec(event)?.[1] ?? '{}') as {
          text?: string
          state?: string
          exitCode?: number | null
        }
        if (kind === 'output' && data.text) {
          // Whole lines only, so a line split across events prints once
          const text = line + data.text
          const cut = text.lastIndexOf('\n')
          if (cut >= 0) ctx.print(text.slice(0, cut + 1))
          line = text.slice(cut + 1)
        }
        if (kind === 'end') {
          if (line) ctx.print(line)
          ctx.progress(`Its app ended: ${data.state}${data.exitCode != null ? ` ${data.exitCode}` : ''}`)
          return
        }
      }
    }
  },
})
