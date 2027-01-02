/** The database a deployed app's server gets: its token opens it and nothing else, and it outlives each deploy. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { beforeAll, expect, it } from 'vitest'
import { createData, dataClient, type DataError } from '../../../packages/sdk/src/data.js'
import { createApp } from '../src/app.js'
import { deploymentsRepo } from '../src/features/deployments/repo.js'
import { testDb } from '../src/kit/index.js'

const ADMIN = 'admin-key-for-the-app-data-test'
const db = await testDb()
const env = { AUTH: 'keys', ADMIN_KEY: ADMIN, STATE_DIR: mkdtempSync(join(tmpdir(), 'app-data-')) }
let app: Awaited<ReturnType<typeof createApp>>
const api = async (path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
  const res = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: res.status, body: (res.status === 204 ? {} : await res.json()) as Record<string, any> }
}
const deploy = (name: string, more: object = {}) => api('/api/v1/deployments', { name, upload: true, ...more })
/** What the app's server has: the two variables its deploy set. */
const inside = async (name: string) => {
  const { LOANER_DATA_URL: base, LOANER_DATA_TOKEN: token } = (await deploymentsRepo(db).get(name))!.env
  return createData({
    base: new URL(base!).pathname,
    headers: { authorization: `Bearer ${token}` },
    fetch: async (path, init) => app.request(String(path), init),
  }).db
}

beforeAll(async () => {
  app = await createApp({ db, env: { ...env, DATA_ORIGIN: 'http://host.docker.internal:4400' } })
})

it('keeps the same database and token across deploys, and never shows the token', async () => {
  const made = await deploy('guestbook', { data: true, env: { TITLE: 'Hi' } })
  expect(made.body).toMatchObject({ data: true, env: ['TITLE', 'LOANER_DATA_URL', 'LOANER_DATA_TOKEN'] })
  expect(JSON.stringify(made.body)).not.toContain('ldt_')
  const before = await inside('guestbook')
  await before.doc('notes/n1').set({ text: 'hello' })
  expect((await deploy('guestbook')).body.data).toBe(true)
  expect((await before.doc('notes/n1').get()).data()).toEqual({ text: 'hello' })
  const { documents } = (await api('/api/v1/data/guestbook/query', { collection: 'notes' })).body
  expect(documents[0].data).toEqual({ text: 'hello' })
})

it('opens one app’s database only, until the access is taken away or the app is deleted', async () => {
  await deploy('first-app', { data: true })
  await deploy('second-app', { data: true })
  const [first, second] = [await inside('first-app'), await inside('second-app')]
  await first.doc('a/1').set({ of: 'first' })
  expect((await second.doc('a/1').get()).exists).toBe(false)
  await deploy('first-app', { data: false })
  expect(
    await first
      .doc('a/1')
      .get()
      .catch((error: DataError) => error.code),
  ).toBe('unauthorized')
  await api('/api/v1/deployments/second-app', undefined, 'DELETE')
  expect(
    await second
      .doc('a/1')
      .get()
      .catch((error: DataError) => error.code),
  ).toBe('unauthorized')
  expect((await api('/api/v1/data/second-app')).status).toBe(404)
})

it('deploys a folder from a machine named by its name, as the other tools take it', async () => {
  const refused = await api('/api/v1/deployments', { name: 'from-machine', machine: { id: 'no-such-box' } })
  expect([refused.status, refused.body.detail]).toEqual([404, expect.stringContaining('no-such-box')])
  const machine = (await api('/api/v1/machines', { name: 'build-box', memoryMiB: 256 })).body
  const made = await api('/api/v1/deployments', { name: 'from-machine', machine: { id: 'build-box' } })
  expect([made.status, made.body.source]).toEqual([202, expect.stringContaining(machine.id)])
  // What a client follows when it is done: the card, never another deploy
  expect(new URL(made.body._links.result.href).pathname).toBe('/api/v1/deployments/from-machine')
  await api(`/api/v1/machines/${machine.id}`, undefined, 'DELETE')
})

it('reads an artifact from a server with only its address, and can’t write there', async () => {
  const server = serve({ fetch: app.fetch, port: 0 })
  await new Promise((resolve) => server.once('listening', resolve))
  const { port } = server.address() as { port: number }
  const { name } = (
    await api('/api/v1/artifacts', { files: [{ path: 'index.html', content: '<title>Shelves</title>' }] })
  ).body
  await api(`/api/v1/data/${name}/write`, { ops: [{ op: 'create', path: 'claims/s1', data: { by: 'Ines' } }] })
  const shelves = dataClient({ url: `http://${name}.localhost:${port}/_loaner` })
  expect((await shelves.collection('claims').get()).size).toBe(1)
  expect(
    await shelves
      .doc('claims/s2')
      .set({ by: 'nobody' })
      .catch((error: DataError) => error.code),
  ).toBe('forbidden')
  // Locked, it asks a server for the password too
  await api(`/api/v1/urls/${name}/password`, { password: 'green kettle' }, 'PUT')
  expect(
    await shelves
      .collection('claims')
      .get()
      .catch((error: DataError) => error.code),
  ).not.toHaveProperty('size')
  const letIn = dataClient({ url: `http://${name}.localhost:${port}/_loaner`, password: 'green kettle' })
  expect((await letIn.collection('claims').get()).size).toBe(1)
  server.close()
})

it('says what to set when a machine couldn’t reach this server', async () => {
  const local = await createApp({
    db: await testDb(),
    env: { ...env, AUTH: 'open', STATE_DIR: mkdtempSync(join(tmpdir(), 'app-data-')) },
  })
  const res = await local.request('/api/v1/deployments', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'guestbook', upload: true, data: true }),
  })
  expect([res.status, ((await res.json()) as { detail: string }).detail]).toEqual([
    422,
    expect.stringContaining('DATA_ORIGIN'),
  ])
})
