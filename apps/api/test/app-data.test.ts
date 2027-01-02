/** The database a deployed app's server gets: its token opens it and nothing else, and it outlives each deploy. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, it } from 'vitest'
import { createData, type DataError } from '../../../packages/sdk/src/data.js'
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
