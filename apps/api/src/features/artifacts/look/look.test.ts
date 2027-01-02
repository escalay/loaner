/** Looking at an artifact: what the answer holds, and how a server comes by the browser it looks with. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createApp } from '../../../app.js'
import type { Driver } from '../../../drivers/index.js'
import { testDb } from '../../../kit/index.js'
import type { PageToOpen } from './browser.js'

const PNG = new Uint8Array([137, 80, 78, 71])
const appWith = async (more: Partial<Parameters<typeof createApp>[0]>) => {
  const app = await createApp({
    db: await testDb(),
    env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'look-')), DATA_ORIGIN: 'http://host.docker.internal:4400' },
    ...more,
  })
  const post = async (path: string, body?: unknown) => {
    const response = await app.request(path, {
      method: 'POST',
      ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    })
    return { status: response.status, body: (await response.json()) as Record<string, any> }
  }
  const publish = async (password?: string) =>
    (await post('/api/v1/artifacts', { files: [{ path: 'index.html', content: '<title>Lunch</title>' }], password }))
      .body.name as string
  return { app, post, publish }
}

it('answers what went wrong, with a picture of each screen that opens with no key', async () => {
  const opened: PageToOpen[] = []
  const { app, post, publish } = await appWith({
    browse: async (page) => {
      opened.push(page)
      return {
        title: 'Lunch',
        problems: [{ kind: 'script error', text: 'x is not defined' }],
        pictures: { desktop: PNG, phone: PNG },
        tall: { desktop: 900, phone: 2600 },
      }
    },
  })
  const name = await publish()
  const { status, body } = await post(`/api/v1/artifacts/${name}/look?path=/about&from=600`)
  expect([status, body.problems]).toEqual([200, [{ kind: 'script error', text: 'x is not defined' }]])
  expect(opened[0]).toMatchObject({
    url: `http://${name}.localhost/about`,
    origin: 'http://host.docker.internal:4400',
    from: 600,
  })
  expect(body.pageHeights).toEqual({ desktop: 900, phone: 2600 })
  expect(opened[0]).not.toHaveProperty('enter')
  for (const picture of [body.pictures.desktop, body.pictures.phone]) {
    const shown = await app.request(new URL(picture).pathname)
    expect([shown.headers.get('content-type'), new Uint8Array(await shown.arrayBuffer())]).toEqual(['image/png', PNG])
  }
  // A locked page lets this browser in, and only it
  await post(`/api/v1/artifacts/${await publish('green kettle')}/look`)
  expect(opened[1]!.enter).toMatch(/^\/_loaner\/pass\/\w+$/)
  // As someone invited, it comes in by a link of its own, and doesn't count as their visit
  const invited = (await post(`/api/v1/artifacts/${name}/people`, { name: 'Ana' })).body as { id: string }
  await post(`/api/v1/artifacts/${name}/look?as=${invited.id}`)
  const host = `${name}.localhost`
  const joined = await app.request(`http://${host}${opened[2]!.enter}`, { headers: { host } })
  expect([joined.status, joined.headers.get('set-cookie')]).toEqual([303, expect.stringContaining('loaner')])
  const { people } = (await (await app.request(`/api/v1/artifacts/${name}/people`)).json()) as {
    people: { name: string; seenAt: string | null }[]
  }
  expect(people.find((one) => one.name === 'Ana')!.seenAt).toBeNull()
  expect((await post(`/api/v1/artifacts/${name}/look?as=prs_nobody`)).status).toBe(404)
})

it('builds its browser at the first look, once, and says to come back', async () => {
  let builds = 0
  let finish = () => {}
  const driver: Driver = {
    name: 'stand-in',
    capabilities: {
      runtime: 'container',
      fork: 'none',
      snapshots: 'none',
      liveNetwork: false,
      console: false,
      egress: 'proxy',
      diskQuota: false,
      templates: true,
      arch: 'x86_64',
      kernel: 'shared',
      fuse: false,
    },
    distros: ['debian'],
    template: async () => {
      builds++
      await new Promise<void>((resolve) => (finish = resolve))
      return { distro: 'debian' }
    },
    boot: async () => {
      throw new Error('no machines here')
    },
    stop: async () => undefined,
  }
  const { post, publish } = await appWith({ drivers: [driver] })
  const look = `/api/v1/artifacts/${await publish()}/look`
  for (const answer of [...(await Promise.all([post(look), post(look)])), await post(look)])
    expect([answer.status, answer.body.detail]).toEqual([409, expect.stringContaining('being built')])
  expect(builds).toBe(1)
  finish()
  // Built: now it gets as far as the machine
  await expect.poll(async () => (await post(look)).body.detail).not.toContain('being built')
  expect(builds).toBe(1)
})

it('says so on a server with no container machines', async () => {
  const { post, publish } = await appWith({})
  const answer = await post(`/api/v1/artifacts/${await publish()}/look`)
  expect([answer.status, answer.body.detail]).toEqual([409, expect.stringContaining('no container machines')])
})
