/** `loaner open <name>`: a deployment's URL, opened in the browser when a person is at the terminal. */
import { spawn } from 'node:child_process'
import { defineJob } from '../engine/job.js'

const OPENER = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open'

export const open = defineJob({
  name: 'open',
  summary: 'Open a deployment’s URL in the browser',
  args: { name: { type: 'string', description: 'The deployment’s name.', positional: true, required: true } },
  examples: [{ run: 'open docs-site', about: 'Its page, in your browser' }],
  run: async (ctx, { name }) => {
    const response = await ctx.api('GET', `/api/v1/deployments/${encodeURIComponent(name)}`)
    const card = (await response.json().catch(() => ({}))) as { url?: string | null; status?: string }
    if (!response.ok) ctx.fail({ title: response.statusText || 'refused', ...card, status: response.status })
    if (!card.url) ctx.fail({ title: `${name} has no URL yet: it is ${card.status}`, status: 409 })
    if (ctx.jsonMode) return ctx.json(card)
    ctx.print(card.url!)
    if (ctx.interactive)
      spawn(OPENER, [card.url!], { detached: true, stdio: 'ignore' })
        .on('error', () => {})
        .unref()
  },
})
