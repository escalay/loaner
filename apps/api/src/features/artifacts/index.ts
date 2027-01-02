/**
 * Artifacts: a page, or a small site of files, online at a URL of its own the moment it is published. Served from
 * Loaner itself (serve.ts), so one takes no machine; every publish is a version that can be gone back to (store.ts).
 */
import { z, type RouteHandler } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { createHash } from 'node:crypto'
import {
  decodeCursor,
  linksOf,
  migrate,
  originOf,
  pageOf,
  ProblemError,
  randomLetters,
  showOnce,
} from '../../kit/index.js'
import { snippetsOf } from '../files/edit.js'
import type { Feature } from '../index.js'
import { isShareName, portHosts, shareUrl } from '../ports/share.js'
import { warningsFor } from './check.js'
import { INDEX } from './files.js'
import { GUIDE_TOPICS, guideText, TOPICS } from './guide.js'
import { PASS } from '../urls/locks.js'
import type { Picture } from './look/browser.js'
import type { Person } from './people.js'
import { GUIDE_PATH, LOOKS_PATH, PATH, routes, TAG, UPLOADS_PATH } from './routes.js'
import { JOIN } from './serve.js'
import { filesIn } from './upload.js'
import { ARTIFACTS_MIGRATIONS, type ArtifactRow } from './schema.js'
import { tools } from './tools.js'

const UPLOAD_MINUTES = 60
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex')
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
    const { artifacts, access, people, data, dataRules, locks, look } = parts
    const hosts = portHosts({ template: env.PORTS_HOST, domain: env.PORTS_DOMAIN })

    const visible = async (c: Context, name: string) => {
      const row = await artifacts.get(name)
      if (!row || !access.canSee(c, row.owner))
        throw new ProblemError('not_found', { detail: `No artifact "${name}". GET ${PATH} lists them.` })
      return row
    }
    const publisherOf = (c: Context, label?: string) => ({ by: access.ownerFor(c), ...(label ? { label } : {}) })

    const cardOf = (origin: string, row: ArtifactRow, locked: boolean) => ({
      name: row.name,
      title: row.title,
      url: shareUrl(origin, row.name, hosts, env.PUBLIC_HOST),
      version: row.version,
      locked,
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
      return { ...cardOf(originOf(c), row, Boolean(await locks.get(row.name))), files, warnings: warnings.flat() }
    }

    const create: RouteHandler<typeof routes.create> = async (c) => {
      const { label, password, ...input } = c.req.valid('json')
      const existing = input.name ? await artifacts.get(input.name) : undefined
      if (existing && access.canSee(c, existing.owner))
        throw new ProblemError('conflict', {
          detail: `You already have an artifact "${existing.name}", at version ${existing.version}: send baseVersion ${existing.version} to publish a new version of it.`,
          extensions: { version: existing.version },
        })
      const row = await artifacts.create({
        ...input,
        owner: access.ownerFor(c),
        ...publisherOf(c, label),
        ...(password ? { before: (made: string) => locks.set(made, password) } : {}),
      })
      return c.json(await publishedOf(c, row), 201, { location: `${PATH}/${row.name}` })
    }
    const list: RouteHandler<typeof routes.list> = async (c) => {
      const query = c.req.valid('query')
      const after = decodeCursor(query.cursor, PositionSchema)
      const rows = await artifacts.list({ owner: access.scope(c), limit: query.limit, ...(after ? { after } : {}) })
      const last = rows[query.limit - 1]
      const origin = originOf(c)
      const locked = await locks.names()
      return c.json(
        pageOf({
          origin,
          path: PATH,
          query,
          name: 'artifacts',
          items: rows.slice(0, query.limit).map((row) => cardOf(origin, row, locked.has(row.name))),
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
      await people.forget(name)
      await dataRules.remove(name)
      await locks.remove(name)
      data.remove(name)
      return c.body(null, 204)
    }

    const guide: RouteHandler<typeof routes.guide> = (c) => {
      const { topic } = c.req.valid('query')
      return c.json(
        {
          topic: topic ?? null,
          text: guideText(topic),
          topics: topic ? [] : TOPICS.map((one) => ({ topic: one, about: GUIDE_TOPICS[one].about })),
          _links: linksOf(originOf(c), { self: GUIDE_PATH, artifacts: PATH }),
        },
        200,
      )
    }

    const personCard = ({ id, name, level, owner, createdAt, seenAt }: Person) => ({
      id,
      name,
      level,
      owner,
      createdAt,
      seenAt,
    })
    const invited = async (c: Context, artifact: string, person: Person) => ({
      ...personCard(person),
      link: `${shareUrl(originOf(c), artifact, hosts, env.PUBLIC_HOST)}${JOIN}${await people.link(person.id)}`,
      _links: linksOf(originOf(c), { artifact: `${PATH}/${artifact}`, people: `${PATH}/${artifact}/people` }),
    })
    const personOf = async (artifact: string, id: string) => {
      const person = id === 'me' ? await people.owner(artifact) : await people.get(artifact, id)
      if (!person)
        throw new ProblemError('not_found', { detail: `${artifact} has nobody with the id ${id}: list its people.` })
      return person
    }
    const listPeople: RouteHandler<typeof routes.people> = async (c) => {
      const { name } = await visible(c, c.req.valid('param').name)
      await people.owner(name)
      const all = (await people.list(name)).map(personCard)
      return c.json(
        {
          count: all.length,
          people: all,
          _links: linksOf(originOf(c), { self: `${PATH}/${name}/people`, artifact: `${PATH}/${name}` }),
        },
        200,
      )
    }
    const invite: RouteHandler<typeof routes.invite> = async (c) => {
      const { name } = await visible(c, c.req.valid('param').name)
      const input = c.req.valid('json')
      c.header('cache-control', 'no-store')
      showOnce(
        c,
        `Invited ${input.name} to ${name} with this Idempotency-Key; the link was shown once, in that answer. Lost it? POST ${PATH}/${name}/people/{person}/links makes another.`,
      )
      return c.json(await invited(c, name, await people.invite(name, input.name, input.level)), 201)
    }
    const link: RouteHandler<typeof routes.link> = async (c) => {
      const params = c.req.valid('param')
      const { name } = await visible(c, params.name)
      const person = await personOf(name, params.person)
      if (c.req.valid('json').endOthers) await people.endLinks(person.id)
      c.header('cache-control', 'no-store')
      showOnce(
        c,
        `Made a link for ${person.name} with this Idempotency-Key; it was shown once, in that answer. Lost it? Make another with a new key.`,
      )
      return c.json(await invited(c, name, person), 201)
    }
    const changePerson: RouteHandler<typeof routes.changePerson> = async (c) => {
      const params = c.req.valid('param')
      const change = c.req.valid('json')
      const { name } = await visible(c, params.name)
      const person = await personOf(name, params.person)
      if (person.owner && change.level === 'write')
        throw new ProblemError('bad_request', { detail: 'The owner stays an admin.' })
      if (change.name || change.level) await people.change(person.id, change)
      return c.json(
        { ...personCard({ ...person, ...change }), _links: linksOf(originOf(c), { people: `${PATH}/${name}/people` }) },
        200,
      )
    }
    const uninvite: RouteHandler<typeof routes.uninvite> = async (c) => {
      const params = c.req.valid('param')
      const { name } = await visible(c, params.name)
      const person = await personOf(name, params.person)
      if (person.owner)
        throw new ProblemError('bad_request', {
          detail: 'The owner stays. To stop their links, make a new one with endOthers.',
        })
      await people.remove(person.id)
      return c.body(null, 204)
    }

    const upload: RouteHandler<typeof routes.upload> = async (c) => {
      const input = c.req.valid('json')
      const existing = input.name ? await artifacts.get(input.name) : undefined
      if (existing ? !access.canSee(c, existing.owner) : input.name !== undefined && !isShareName(input.name))
        throw existing
          ? new ProblemError('conflict', { detail: `"${input.name}" is taken. Pick another name.` })
          : new ProblemError('bad_request', {
              detail: `"${input.name}" can't be a name: 3 to 40 lowercase letters, digits and dashes.`,
            })
      const token = randomLetters(40)
      const until = Date.now() + UPLOAD_MINUTES * 60_000
      await artifacts.addUpload({
        hash: hashOf(token),
        name: input.name ?? null,
        title: input.title ?? null, // An artifact keeps its owner, whoever asked for the link
        owner: existing ? existing.owner : access.ownerFor(c),
        by: access.ownerFor(c),
        until,
      })
      const local = !env.PUBLIC_HOST || /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(env.PUBLIC_HOST)
      const url = `${local ? originOf(c) : `https://${env.PUBLIC_HOST}`}${UPLOADS_PATH}/${token}`
      c.header('cache-control', 'no-store')
      showOnce(
        c,
        'Made an upload link with this Idempotency-Key; it was shown once, in that answer. Lost it? Ask for another with a new key.',
      )
      return c.json(
        {
          url,
          expiresAt: new Date(until).toISOString(),
          send: `npx -y loaner-sdk publish <folder> --upload '${url}'   (or: tar -czf - -C <folder> . | curl -fsS -T - -H 'content-type: application/gzip' '${url}')`,
          _links: linksOf(originOf(c), { artifacts: PATH }),
        },
        201,
      )
    }
    const send: RouteHandler<typeof routes.send> = async (c) => {
      const pending = await artifacts.upload(hashOf(c.req.valid('param').token))
      if (!pending || pending.until < Date.now())
        throw new ProblemError('not_found', {
          detail: `This upload link is unknown or has expired (each works for an hour): upload_artifact makes a new one.`,
        })
      const files = filesIn(new Uint8Array(await c.req.arrayBuffer()))
      const { owner, by, name, title } = pending
      const live = name ? await artifacts.get(name) : undefined
      if (live && live.owner !== owner)
        throw new ProblemError('conflict', { detail: `"${name}" is taken. Ask for another upload link.` })
      const row = live
        ? await artifacts.publish({
            name: live.name,
            baseVersion: live.version,
            files,
            replace: true,
            by,
            ...(title ? { title } : {}),
          })
        : await artifacts.create({ files, owner, by, ...(name ? { name } : {}), ...(title ? { title } : {}) })
      // Sent again, the folder is the next version of the same artifact
      await artifacts.nameUpload(pending.hash, row.name)
      return c.json(await publishedOf(c, row), 201)
    }

    const publicOrigin =
      env.PUBLIC_HOST && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(env.PUBLIC_HOST)
        ? `https://${env.PUBLIC_HOST}`
        : undefined
    const lookAt: RouteHandler<typeof routes.look> = async (c) => {
      const row = await visible(c, c.req.valid('param').name)
      const origin = originOf(c)
      if (!publicOrigin && !env.DATA_ORIGIN)
        throw new ProblemError('conflict', {
          detail:
            'A machine can’t reach this server at localhost: set DATA_ORIGIN (http://host.docker.internal:4400 on your own computer).',
        })
      const { path: wanted = '/', as: who, from } = c.req.valid('query')
      const person = who === undefined ? undefined : await personOf(row.name, who)
      const enter = person
        ? `${JOIN}${people.pass(person.id)}`
        : (await locks.get(row.name))
          ? `${PASS}${await locks.pass(row.name)}`
          : undefined
      const seen = await look.open({
        url: `${shareUrl(origin, row.name, hosts, env.PUBLIC_HOST)}${wanted}`,
        ...(enter ? { enter } : {}),
        ...(from ? { from } : {}),
        ...(publicOrigin ? {} : { origin: env.DATA_ORIGIN! }),
      })
      const pictureOf = (picture: string) => `${publicOrigin ?? origin}${LOOKS_PATH}/${seen.id}/${picture}.png`
      return c.json(
        {
          name: row.name,
          version: row.version,
          title: seen.title,
          problems: seen.problems,
          pageHeights: seen.tall,
          pictures: { desktop: pictureOf('desktop'), phone: pictureOf('phone') },
          _links: linksOf(origin, { artifact: `${PATH}/${row.name}` }),
        },
        200,
      )
    }
    const picture: RouteHandler<typeof routes.picture> = async (c) => {
      const { id, picture: file } = c.req.valid('param')
      const png = await look.picture(id, file.replace('.png', '') as Picture)
      if (!png)
        throw new ProblemError('not_found', { detail: 'This picture is gone: they are kept for an hour. Look again.' })
      return c.body(new Uint8Array(png), 200, {
        'content-type': 'image/png',
        'cache-control': 'private, max-age=3600',
      }) as never
    }

    app.openapi(routes.look, lookAt)
    app.openapi(routes.picture, picture)
    app.openapi(routes.guide, guide)
    app.openapi(routes.people, listPeople)
    app.openapi(routes.invite, invite)
    app.openapi(routes.link, link)
    app.openapi(routes.changePerson, changePerson)
    app.openapi(routes.uninvite, uninvite)
    app.openapi(routes.upload, upload)
    app.openapi(routes.send, send)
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
    const ana = (await (
      await request(`${PATH}/${read}/people`, { method: 'POST', body: JSON.stringify({ name: 'Ana' }) })
    ).json()) as { id: string }
    return {
      artifact_guide: { topic: 'design' },
      publish_artifact: { files: SAMPLE },
      look_at_artifact: { name: read },
      edit_artifact: { name: edited, baseVersion: 1, edits: [{ oldText: '<h1>Team lunch', newText: '<h1>Lunch' }] },
      read_artifact: { name: read },
      get_artifact: { name: read },
      list_artifacts: {},
      list_artifact_versions: { name: read },
      restore_artifact: { name: restored, baseVersion: 1, version: 1 },
      delete_artifact: { name: doomed },
      upload_artifact: {},
      invite_to_artifact: { artifact: read, name: 'Ben' },
      artifact_link: { artifact: read },
      list_artifact_people: { artifact: read },
      change_artifact_person: { artifact: read, name: 'Nour' },
      remove_from_artifact: { artifact: read, person: ana.id },
    }
  },
}
