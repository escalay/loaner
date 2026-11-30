/** Updates through the API: who may see them, a check, a request left for the updater, a hook called, and the 409s. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createApp, VERSION } from '../../app.js'
import { hashApiKey, testDb } from '../../kit/index.js'

const ADMIN = 'admin-key'
const headers = { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }
const latest = (version: string) => `data:application/json,${encodeURIComponent(JSON.stringify({ latest: version }))}`

const appWith = async (env: Record<string, string> = {}) => {
  const stateDir = mkdtempSync(join(tmpdir(), 'loaner-updates-'))
  const app = await createApp({
    db: await testDb(),
    env: { AUTH: 'keys', API_KEYS: `deploy:${hashApiKey(ADMIN)}`, STATE_DIR: stateDir, ...env },
  })
  const call = (method: string, path: string, body?: unknown, auth = headers) =>
    app.request(path, { method, headers: auth, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  /** The updater beside it, as its heartbeat says. */
  const updaterRuns = () => {
    mkdirSync(join(stateDir, 'updates'), { recursive: true })
    writeFileSync(
      join(stateDir, 'updates', 'updater.json'),
      JSON.stringify({ at: new Date().toISOString(), version: '1.2.1' }),
    )
  }
  return { app, call, stateDir, updaterRuns }
}

describe('updates', () => {
  it('shows what runs and what is newest, after a check', async () => {
    const { call } = await appWith({ LOANER_UPDATE_URL: latest('99.0.0') })
    expect(await (await call('GET', '/api/v1/updates')).json()).toMatchObject({
      current: VERSION,
      latest: null,
      newer: false,
      how: 'manual',
    })
    const checked = await (await call('POST', '/api/v1/updates/check')).json()
    expect(checked).toMatchObject({ latest: { version: '99.0.0' }, newer: true })
  })

  it('takes "nothing released yet" as an answer, not a failure', async () => {
    const { call } = await appWith({ LOANER_UPDATE_URL: 'data:application/json,{"latest":null}' })
    const checked = await call('POST', '/api/v1/updates/check')
    expect(checked.status).toBe(200)
    expect(await checked.json()).toMatchObject({ latest: null, newer: false })
  })

  it('is only for a key that reaches everything', async () => {
    const { app, call } = await appWith()
    const made = (await (await call('POST', '/api/keys', { name: 'an-app' })).json()) as { key: string }
    const theirs = await app.request('/api/v1/updates', { headers: { authorization: `Bearer ${made.key}` } })
    expect(theirs.status).toBe(403)
  })

  it('leaves a request for the updater, whole, and refuses what isn’t newer', async () => {
    const { call, stateDir, updaterRuns } = await appWith()
    updaterRuns()
    expect((await call('POST', '/api/v1/updates/requests', { version: '0.0.1' })).status).toBe(409)
    expect((await call('POST', '/api/v1/updates/requests', { version: 'v2' })).status).toBe(409)
    const asked = await call('POST', '/api/v1/updates/requests', { version: '99.0.0' })
    expect(asked.status).toBe(202)
    expect(await asked.json()).toMatchObject({ how: 'updater', updater: { present: true } })
    const request = JSON.parse(readFileSync(join(stateDir, 'updates', 'request.json'), 'utf8'))
    expect(request).toMatchObject({ version: '99.0.0', id: expect.any(String), at: expect.any(String) })
  })

  it('calls the deploy hook where no updater runs, and says so when nothing can update', async () => {
    const none = await appWith()
    const refused = await none.call('POST', '/api/v1/updates/requests', { version: '99.0.0' })
    expect(refused.status).toBe(409)
    expect((await refused.json()).detail).toContain('docker compose pull')
    const hooked = await appWith({ LOANER_UPDATE_HOOK: 'data:text/plain,restarting' })
    const asked = await hooked.call('POST', '/api/v1/updates/requests', { version: '99.0.0' })
    expect(asked.status).toBe(202)
    expect(existsSync(join(hooked.stateDir, 'updates', 'request.json'))).toBe(false)
  })

  it('turns automatic updates on only beside the updater', async () => {
    const { call, updaterRuns } = await appWith()
    expect((await call('PATCH', '/api/v1/updates', { auto: true })).status).toBe(409)
    updaterRuns()
    expect(await (await call('PATCH', '/api/v1/updates', { auto: true, check: false })).json()).toMatchObject({
      auto: true,
      check: false,
    })
  })
})
