/** `loaner deploy [folder]`: a folder on this computer put online at a URL of its name, built and kept running. */
import { readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { packFolder } from '../../src/pack.js'
import { defineJob, type JobContext } from '../engine/job.js'

const DEPLOYMENTS = '/api/v1/deployments'

/** A deployment name from the folder: its package.json name (`@shop/api` is `shop-api`), else the folder's own. */
export const nameOf = (folder: string) => {
  let name = basename(resolve(folder))
  try {
    name = (JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { name?: string }).name ?? name
  } catch {
    // No package.json: the folder's name
  }
  return name
    .toLowerCase()
    .replace(/^@/, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '')
}

/** `KEY=value` lines, as a .env file holds them: comments, blank lines and `export ` skipped, quotes taken off. */
export const envOf = (text: string) =>
  Object.fromEntries(
    text
      .split('\n')
      .map((line) => line.trim().replace(/^export\s+/, ''))
      .filter((line) => line && !line.startsWith('#') && line.includes('='))
      .map((line) => {
        const at = line.indexOf('=')
        const value = line.slice(at + 1).trim()
        return [line.slice(0, at).trim(), /^(['"]).*\1$/.test(value) ? value.slice(1, -1) : value]
      }),
  )

/** The JSON of an answer, or the job stops with its problem. */
const answerOf = async <T>(ctx: JobContext, response: Response) => {
  const json = (await response.json().catch(() => ({}))) as T & Record<string, unknown>
  if (!response.ok) ctx.fail({ title: response.statusText || 'refused', ...json, status: response.status })
  return json
}

type Card = { name: string; status: string; step: string | null; error: string | null; url: string | null }

/** Follows a deploy until it is served (prints its URL) or failed (stops with its step and error). */
const followed = async (ctx: JobContext, first: Card, next: () => Promise<Card>, ready: string) => {
  let card = first
  let said = ''
  while (card.status === 'building' || card.status === 'waiting') {
    if (card.step && card.step !== said) ctx.progress(`Building: ${(said = card.step)}`)
    if (ctx.signal.aborted) ctx.fail({ title: `Stopped waiting; ${card.name} goes on building`, status: 408 })
    card = await next()
  }
  if (card.status === 'failed')
    ctx.fail({
      title: `${card.name} failed at ${card.step}`,
      status: 422,
      detail: `${card.error ?? ''}\nloaner logs ${card.name} --of build shows each step.`,
    })
  ctx.progress(ready)
  if (ctx.jsonMode) ctx.json(card)
  else ctx.print(card.url ?? '')
}

/** Sends a folder to an upload link and follows the deploy, needing no sign-in: the link is the key. */
const toLink = async (ctx: JobContext, folder: string, link: string) => {
  // A link without its scheme (as servers before 0.8.1 handed it over): https, or http for this computer
  const url = new URL(/^https?:\/\//.test(link) ? link : `${/^(localhost|127\.0\.0\.1)[:/]/.test(link) ? 'http' : 'https'}://${link}`)
  if (!/\/api\/v1\/uploads\/[A-Za-z0-9]+$/.test(url.pathname))
    ctx.fail({ title: `${link} is not an upload link (…/api/v1/uploads/<token>)`, status: 400 })
  ctx.progress(`Packing ${resolve(folder)}`)
  const archive = await packFolder(folder)
  ctx.progress(`Uploading ${Math.ceil(archive.length / 1024)} KB`)
  const read = async (response: Response) => {
    const json = (await response.json().catch(() => ({}))) as Card & Record<string, unknown>
    if (!response.ok) ctx.fail({ title: response.statusText || 'refused', ...json, status: response.status })
    return json
  }
  const sent = await read(
    await fetch(url, { method: 'PUT', body: archive, headers: { 'content-type': 'application/gzip' }, signal: ctx.signal }),
  )
  await followed(
    ctx,
    sent,
    async () => read(await fetch(`${url}?wait=25`, { headers: { accept: 'application/json' }, signal: ctx.signal })),
    `Ready: ${sent.name} is served`,
  )
}

export const deploy = defineJob({
  name: 'deploy',
  summary: 'Put a folder online at a URL of its name, built and kept running',
  description:
    'Packs the folder (inside a git repository what git keeps; never node_modules, .git or .env files), uploads it, and waits while Loaner builds and starts it. Prints its URL, which stays the same when you deploy the same name again. Next.js, Astro, Vite and any app with a "start" script listening on $PORT need nothing else; a loaner.json says what to run otherwise. In a monorepo, give the app’s own folder: a lockfile at the top isn’t in it, so it installs with npm install.',
  args: {
    folder: { type: 'string', description: 'The app’s folder.', positional: true, default: '.' },
    name: {
      type: 'string',
      description: 'Its name, also in its URL (default: package.json’s name, else the folder’s).',
    },
    preview: {
      type: 'boolean',
      description: 'A preview: stops after 2 idle hours, instead of running until deleted.',
      default: false,
    },
    'env-file': { type: 'string', description: 'A .env file whose values its build and start get.' },
    env: { type: 'string', description: 'KEY=value for its build and start; give it again for more.', multiple: true },
    upload: {
      type: 'string',
      description:
        'An upload link from a deploy made elsewhere (deploy_app with upload, an agent): sends the folder there, with no sign-in.',
    },
    password: { type: 'string', description: 'Ask whoever opens its URL for this first (4 characters or more).' },
    data: {
      type: 'boolean',
      description: 'A database for its server that outlives every deploy (dataClient() from loaner-sdk/data).',
      default: false,
    },
    memory: {
      type: 'number',
      description: 'Its machine’s memory in MiB, when a build ran out (the failure says how much to ask for).',
    },
  },
  examples: [
    { run: 'deploy', about: 'This folder, named after its package.json' },
    { run: 'deploy ./site --name docs-site --env-file .env.production', about: 'A folder, a name, its secrets' },
    { run: 'deploy --preview', about: 'A preview that stops when idle' },
    { run: "deploy --password 'green kettle'", about: 'Only for people who know the password' },
    { run: "deploy ./site --upload 'https://loaner.example.com/api/v1/uploads/…'", about: 'To a link, signed out' },
  ],
  run: async (ctx, args) => {
    if (args.upload) return toLink(ctx, args.folder, args.upload)
    const name = args.name ?? nameOf(args.folder)
    if (name.length < 3) ctx.fail({ title: `No name to deploy ${args.folder} as: give --name`, status: 400 })
    const env = {
      ...(args['env-file'] ? envOf(readFileSync(args['env-file'], 'utf8')) : {}),
      ...envOf((args.env ?? []).join('\n')),
    }
    ctx.progress(`Packing ${resolve(args.folder)}`)
    const archive = await packFolder(args.folder)
    await answerOf(
      ctx,
      await ctx.api('POST', DEPLOYMENTS, {
        name,
        kind: args.preview ? 'preview' : 'app',
        env,
        upload: true,
        ...(args.memory ? { memoryMiB: args.memory } : {}),
        ...(args.password ? { password: args.password } : {}),
        ...(args.data ? { data: true } : {}),
      }),
    )
    ctx.progress(`Uploading ${Math.ceil(archive.length / 1024)} KB as ${name}`)
    const sent = await answerOf<Card>(
      ctx,
      await ctx.api('PUT', `${DEPLOYMENTS}/${name}/archive`, archive, { 'content-type': 'application/gzip' }),
    )
    await followed(
      ctx,
      sent,
      async () => answerOf<Card>(ctx, await ctx.api('GET', `${DEPLOYMENTS}/${name}?wait=25`)),
      `Ready: ${name} is served, and kept up${args.preview ? ' until it idles for 2 hours' : ' until deleted'}`,
    )
  },
})
