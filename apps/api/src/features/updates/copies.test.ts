/** The copies a backup takes: whole while the database is written to, and enough to start again from. */
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createApp } from '../../app.js'
import { openDb } from '../../kit/index.js'
import { copyDatabases } from './copies.js'

const start = async (dir: string) =>
  createApp({ db: await openDb(`file:${join(dir, 'state.sqlite')}`), env: { STATE_DIR: dir } })
const api = async (
  app: Awaited<ReturnType<typeof createApp>>,
  path: string,
  body?: unknown,
  method = body ? 'POST' : 'GET',
) =>
  (
    await app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  ).json() as Promise<Record<string, any>>

it('brings a server back on another disk: its artifacts, their people, rules and data', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'copies-'))
  const app = await start(dir)
  const { name } = await api(app, '/api/v1/artifacts', {
    files: [{ path: 'index.html', content: '<title>Kept</title>kept' }],
  })
  const { link } = await api(app, `/api/v1/artifacts/${name}/people`, { name: 'Ana' })
  await api(app, `/api/v1/data/${name}/write`, { ops: [{ op: 'create', path: 'notes/n1', data: { text: 'hello' } }] })
  expect(await copyDatabases(dir, join(dir, 'state.sqlite'))).toBe(2)
  // Nothing changed, nothing copied; then only what did
  expect(await copyDatabases(dir, join(dir, 'state.sqlite'))).toBe(0)
  await api(app, `/api/v1/data/${name}/write`, { ops: [{ op: 'create', path: 'notes/n2', data: { text: 'again' } }] })
  expect(await copyDatabases(dir, join(dir, 'state.sqlite'))).toBe(1)

  // docs/backups.md: the copies and the artifacts' files, put into an empty state folder
  const fresh = mkdtempSync(join(tmpdir(), 'copies-restored-'))
  const latest = join(dir, 'backups', 'latest')
  copyFileSync(join(latest, 'state.sqlite'), join(fresh, 'state.sqlite'))
  cpSync(join(latest, 'data'), join(fresh, 'data'), { recursive: true })
  cpSync(join(dir, 'artifacts'), join(fresh, 'artifacts'), { recursive: true })
  const back = await start(fresh)
  const found = await api(back, `/api/v1/data/${name}/query`, { collection: 'notes' })
  expect(found.documents.map((doc: { data: { text: string } }) => doc.data.text)).toEqual(['hello', 'again'])
  const host = `${name}.localhost`
  expect(await (await back.request(`http://${host}/`, { headers: { host } })).text()).toContain('kept')
  const joined = await back.request(`http://${host}${new URL(link).pathname}`, { headers: { host } })
  expect(joined.status).toBe(303)

  await api(app, `/api/v1/artifacts/${name}`, undefined, 'DELETE').catch(() => undefined)
  await copyDatabases(dir, join(dir, 'state.sqlite'))
  expect(readdirSync(join(latest, 'data'))).toEqual([])
  mkdirSync(fresh, { recursive: true })
  expect(existsSync(join(fresh, 'state.sqlite'))).toBe(true)
})
