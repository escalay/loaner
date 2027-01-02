/**
 * Artifacts: a page, or a small site of files, online at a URL of its own the moment it is published. Served from
 * Loaner itself (serve.ts), so one takes no machine; every publish is a version that can be gone back to (store.ts).
 */
import { z, type RouteHandler } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { decodeCursor, linksOf, migrate, originOf, pageOf, ProblemError } from '../../kit/index.js'
import { snippetsOf } from '../files/edit.js'
import type { Feature } from '../index.js'
import { portHosts, shareUrl } from '../ports/share.js'
import { warningsFor } from './check.js'
import { INDEX } from './files.js'
import { GUIDE_TOPICS, guideText, TOPICS } from './guide.js'
import { GUIDE_PATH, PATH, routes, TAG } from './routes.js'
import { ARTIFACTS_MIGRATIONS, type ArtifactRow } from './schema.js'
import { tools } from './tools.js'

const PositionSchema = z.object({ createdAt: z.string(), name: z.string() })
const isText = (type: string) => /^text\/|json|javascript|svg|manifest/.test(type)

const SAMPLE = [
  {
    path: INDEX,
    content:
      '<!doctype html><meta name="viewport" content="width=device-width"><title>Team lunch</title><h1>Team lunch</h1>',
  },
]

export const feature: Feature = {
  name: 'artifacts',
  switch: 'artifacts',
  tag: {
    name: TAG,
    description: 'Pages online at a URL of their own the moment they are published, with every version kept.',
  },
  migrations: ARTIFACTS_MIGRATIONS,
  register: async (app, { db, env, parts }) => {
    await migrate(db, 'artifacts', ARTIFACTS_MIGRATIONS)
    const { artifacts, access } = parts
    const hosts = portHosts({ template: env.PORTS_HOST, domain: env.PORTS_DOMAIN })

    const visible = async (c: Context, name: string) => {
      const row = await artifacts.get(name)
      if (!row || !access.canSee(c, row.owner))
        throw new ProblemError('not_found', { detail: `No artifact "${name}". GET ${PATH} lists them.` })
      return row
    }
    const publisherOf = (c: Context, label?: string) => ({ by: access.ownerFor(c), ...(label ? { label } : {}) })

    const cardOf = (origin: string, row: ArtifactRow) => ({
      name: row.name,
      title: row.title,
      url: shareUrl(origin, row.name, hosts, env.PUBLIC_HOST),
      version: row.version,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      _links: linksOf(origin, {
        self: `${PATH}/${row.name}`,
        file: `${PATH}/${row.name}/file`,
        versions: `${PATH}/${row.name}/versions`,
        list: PATH,
      }),
    })
    const publishedOf = async (c: Context, row: ArtifactRow) => {
      const files = await artifacts.filesOf(row.name, row.version)
      const pages = files.filter((file) => file.path.endsWith('.html'))
      const warnings = await Promise.all(
        pages.map(async (page) => warningsFor(page.path, (await artifacts.read(page)).toString('utf8'), files)),
      )
      return { ...cardOf(originOf(c), row), files, warnings: warnings.flat() }
    }

    const create: RouteHandler<typeof routes.create> = async (c) => {
      const { label, ...input } = c.req.valid('json')
      const existing = input.name ? await artifacts.get(input.name) : undefined
      if (existing && access.canSee(c, existing.owner))
        throw new ProblemError('conflict', {
          detail: `You already have an artifact "${existing.name}", at version ${existing.version}: send baseVersion ${existing.version} to publish a new version of it.`,
          extensions: { version: existing.version },
        })
      const row = await artifacts.create({ ...input, owner: access.ownerFor(c), ...publisherOf(c, label) })
      return c.json(await publishedOf(c, row), 201, { location: `${PATH}/${row.name}` })
    }
    const list: RouteHandler<typeof routes.list> = async (c) => {
      const query = c.req.valid('query')
      const after = decodeCursor(query.cursor, PositionSchema)
      const rows = await artifacts.list({ owner: access.scope(c), limit: query.limit, ...(after ? { after } : {}) })
      const last = rows[query.limit - 1]
      const origin = originOf(c)
      return c.json(
        pageOf({
          origin,
          path: PATH,
          query,
          name: 'artifacts',
          items: rows.slice(0, query.limit).map((row) => cardOf(origin, row)),
          next: rows.length > query.limit && last ? { createdAt: last.createdAt, name: last.name } : null,
        }),
        200,
      )
    }
    const get: RouteHandler<typeof routes.get> = async (c) =>
      c.json(await publishedOf(c, await visible(c, c.req.valid('param').name)), 200)

    const publish: RouteHandler<typeof routes.publish> = async (c) => {
      const { name } = await visible(c, c.req.valid('param').name)
      const { label, ...change } = c.req.valid('json')
      const row = await artifacts.publish({ ...change, name, ...publisherOf(c, label) })
      return c.json(await publishedOf(c, row), 201, { location: `${PATH}/${name}` })
    }
    const edit: RouteHandler<typeof routes.edit> = async (c) => {
      const { name } = await visible(c, c.req.valid('param').name)
      const { label, path = INDEX, ...change } = c.req.valid('json')
      const { row, content, changed } = await artifacts.edit({ ...change, name, path, ...publisherOf(c, label) })
      return c.json({ ...(await publishedOf(c, row)), snippets: snippetsOf(content, changed) }, 201, {
        location: `${PATH}/${name}`,
      })
    }
    const restore: RouteHandler<typeof routes.restore> = async (c) => {
      const { name } = await visible(c, c.req.valid('param').name)
      const row = await artifacts.restore({ ...c.req.valid('json'), name, ...publisherOf(c) })
      return c.json(await publishedOf(c, row), 201, { location: `${PATH}/${name}` })
    }
    const versions: RouteHandler<typeof routes.versions> = async (c) => {
      const live = await visible(c, c.req.valid('param').name)
      const rows = await artifacts.versions(live.name)
      return c.json(
        {
          count: rows.length,
          versions: rows.map((row) => ({
            version: row.version,
            live: row.version === live.version,
            label: row.label,
            publishedBy: row.publishedBy,
            files: row.files.length,
            bytes: row.files.reduce((sum, file) => sum + file.bytes, 0),
            createdAt: row.createdAt,
          })),
          _links: linksOf(originOf(c), { self: `${PATH}/${live.name}/versions`, artifact: `${PATH}/${live.name}` }),
        },
        200,
      )
    }
    const read: RouteHandler<typeof routes.read> = async (c) => {
      const row = await visible(c, c.req.valid('param').name)
      const { path = INDEX, version = row.version, offset = 1, limit } = c.req.valid('query')
      const files = await artifacts.filesOf(row.name, version)
      const file = files.find((one) => one.path === path)
      if (!file)
        throw new ProblemError('not_found', {
          detail: `${row.name} has no file ${path} in version ${version}. It has: ${files.map((one) => one.path).join(', ')}.`,
        })
      const bytes = await artifacts.read(file)
      const text = isText(file.type)
      const lines = text ? bytes.toString('utf8').split('\n') : []
      const end = limit ? offset - 1 + limit : lines.length
      return c.json(
        {
          name: row.name,
          version,
          liveVersion: row.version,
          path,
          type: file.type,
          bytes: file.bytes,
          encoding: text ? ('utf8' as const) : ('base64' as const),
          content: text ? lines.slice(offset - 1, end).join('\n') : bytes.toString('base64'),
          totalLines: text ? lines.length : null,
          nextOffset: text && end < lines.length ? end + 1 : null,
          _links: linksOf(originOf(c), { self: `${PATH}/${row.name}/file`, artifact: `${PATH}/${row.name}` }),
        },
        200,
      )
    }
    const remove: RouteHandler<typeof routes.remove> = async (c) => {
      const { name } = await visible(c, c.req.valid('param').name)
      await artifacts.remove(name)
      return c.body(null, 204)
    }

    const guide: RouteHandler<typeof routes.guide> = (c) => {
      const { topic } = c.req.valid('query')
      return c.json(
        {
          topic: topic ?? null,
          text: guideText(topic),
          topics: TOPICS.map((one) => ({ topic: one, about: GUIDE_TOPICS[one].about })),
          _links: linksOf(originOf(c), { self: GUIDE_PATH, artifacts: PATH }),
        },
        200,
      )
    }

    app.openapi(routes.guide, guide)
    app.openapi(routes.create, create)
    app.openapi(routes.list, list)
    app.openapi(routes.get, get)
    app.openapi(routes.publish, publish)
    app.openapi(routes.versions, versions)
    app.openapi(routes.edit, edit)
    app.openapi(routes.read, read)
    app.openapi(routes.restore, restore)
    app.openapi(routes.remove, remove)
  },
  tools,
  samples: async (request) => {
    const made = async () => {
      const response = await request(PATH, { method: 'POST', body: JSON.stringify({ files: SAMPLE }) })
      const { name, detail } = (await response.json()) as { name?: string; detail?: string }
      if (!name) throw new Error(`Sample artifact (${response.status}): ${detail}`)
      return name
    }
    const [read, edited, restored, doomed] = await Promise.all([made(), made(), made(), made()])
    return {
      artifact_guide: { topic: 'design' },
      publish_artifact: { files: SAMPLE },
      edit_artifact: { name: edited, baseVersion: 1, edits: [{ oldText: '<h1>Team lunch', newText: '<h1>Lunch' }] },
      read_artifact: { name: read },
      get_artifact: { name: read },
      list_artifacts: {},
      list_artifact_versions: { name: read },
      restore_artifact: { name: restored, baseVersion: 1, version: 1 },
      delete_artifact: { name: doomed },
    }
  },
}
