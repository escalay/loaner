/** `loaner publish [folder]`: a folder of files online at once as an artifact, with no machine and no build. */
import { resolve } from 'node:path'
import { packFolder } from '../../src/pack.js'
import { defineJob, type JobContext } from '../engine/job.js'

const UPLOADS = '/api/v1/artifact-uploads'

type Published = { name: string; url: string; version: number; warnings: string[] }

const answerOf = async <T>(ctx: JobContext, response: Response) => {
  const json = (await response.json().catch(() => ({}))) as T & Record<string, unknown>
  if (!response.ok) ctx.fail({ title: response.statusText || 'refused', ...json, status: response.status })
  return json
}

export const publish = defineJob({
  name: 'publish',
  summary: 'Put a folder of files online at once, with no build',
  description:
    'Packs a folder with an index.html at its top (inside a git repository what git keeps; hidden files never) and publishes it as an artifact: a page at a URL of its own, served as it is. Prints the URL. With --name, publishes a new version of that artifact at the same URL. For an app with a server or a build step, use loaner deploy.',
  args: {
    folder: { type: 'string', description: 'The folder, with an index.html.', positional: true, default: '.' },
    name: { type: 'string', description: 'The artifact to publish to, or a name for a new one (default: a random one).' },
    title: { type: 'string', description: 'Its title (default: the page’s <title>).' },
    password: { type: 'string', description: 'Ask whoever opens it for this first (4 characters or more).' },
    upload: {
      type: 'string',
      description: 'A link made elsewhere (upload_artifact, an agent): sends the folder there, with no sign-in.',
    },
  },
  examples: [
    { run: 'publish ./site', about: 'A new page; prints its URL' },
    { run: 'publish ./site --name team-lunch', about: 'A new version at the same URL' },
    { run: "publish ./site --password 'green kettle'", about: 'Only for people who know the password' },
    { run: "publish ./site --upload 'https://loaner.example.com/api/v1/artifact-uploads/…'", about: 'To a link, signed out' },
  ],
  run: async (ctx, args) => {
    if (args.upload && args.password)
      ctx.fail({ title: 'A link takes no password: whoever made it runs loaner url lock <name>', status: 400 })
    ctx.progress(`Packing ${resolve(args.folder)}`)
    const archive = await packFolder(args.folder)
    const headers = { 'content-type': 'application/gzip' }
    const toLink = async (link: string) => {
      if (!URL.canParse(link) || !/\/api\/v1\/artifact-uploads\/[a-z0-9]+$/.test(new URL(link).pathname))
        ctx.fail({ title: `${link} is not a publish link (…${UPLOADS}/<token>)`, status: 400 })
      return fetch(link, { method: 'PUT', body: archive, headers, signal: ctx.signal })
    }
    const signedIn = async () => {
      const { url } = await answerOf<{ url: string }>(
        ctx,
        await ctx.api('POST', UPLOADS, {
          ...(args.name ? { name: args.name } : {}),
          ...(args.title ? { title: args.title } : {}),
        }),
      )
      return ctx.api('PUT', new URL(url).pathname, archive, headers)
    }
    const made = await answerOf<Published>(ctx, args.upload ? await toLink(args.upload) : await signedIn())
    if (args.password)
      await answerOf(
        ctx,
        await ctx.api('PUT', `/api/v1/urls/${encodeURIComponent(made.name)}/password`, { password: args.password }),
      )
    for (const warning of made.warnings) ctx.progress(`Warning: ${warning}`)
    ctx.progress(`Online: version ${made.version}. After a change: loaner publish ${args.folder} --name ${made.name}`)
    if (ctx.jsonMode) ctx.json(made)
    else ctx.print(made.url)
  },
})
