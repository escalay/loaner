/**
 * A deployed box: keys asked for, ADMIN_KEY sees everything and makes keys for apps, and an agent signs in with OAuth
 * approved by the admin key on the box's own page, then reaches only what it makes.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { stopAllMachines } from '../src/features/machines/pool.js'
import { generateOAuthKey } from '../src/kit/oauth/index.js'
import { testDb } from '../src/kit/index.js'
import { approveSignIn, connectAgent } from '../src/kit/testing/index.js'

const ADMIN = 'admin-key-for-the-test-0123456789'
const ORIGIN = 'http://localhost'
let app: Awaited<ReturnType<typeof createApp>>

beforeAll(async () => {
  app = await createApp({
    db: await testDb(),
    env: {
      AUTH: 'keys',
      ADMIN_KEY: ADMIN,
      OAUTH_SIGNING_KEY: await generateOAuthKey(),
      STATE_DIR: mkdtempSync(join(tmpdir(), 'sign-in-')),
    },
  })
})

const as = (key: string | undefined, path: string, init: RequestInit = {}) =>
  app.request(`${ORIGIN}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
  })

afterAll(() => stopAllMachines('the test ended'), 60_000)

describe('a box with keys', () => {
  it('asks for a key, and the admin key reaches everything and makes keys for apps', async () => {
    expect((await as(undefined, '/api/v1/machines')).status).toBe(401)
    expect((await as('wrong', '/api/v1/machines')).status).toBe(401)
    expect((await as(ADMIN, '/api/v1/machines')).status).toBe(200)
    const made = await as(ADMIN, '/api/keys', { method: 'POST', body: JSON.stringify({ name: 'billing-app' }) })
    expect(made.status).toBe(201)
    const { key } = (await made.json()) as { key: string }
    expect((await as(key, '/api/v1/machines')).status).toBe(200)
  })

  it('lets an agent sign in with OAuth when the admin key approves, and only then', async () => {
    const form = (key: string) => (query: URLSearchParams) =>
      approveSignIn(app, query, {
        form: { action: '/oauth/approve', fields: { key, decision: 'approve' } },
      })
    const refused = await connectAgent(app, { address: `${ORIGIN}/mcp`, approve: form('not the key') })
    expect([refused.tokens, refused.page.status, refused.html]).toEqual([
      null,
      403,
      expect.stringContaining('not this server’s admin key'),
    ])
    const { tokens } = await connectAgent(app, { address: `${ORIGIN}/mcp`, approve: form(ADMIN), name: 'Test Agent' })
    expect(tokens?.access_token).toBeTruthy()
    // The token is for the address the agent connected to (connectAgent calls by path, as the app's own origin)
    const agent = tokens!.access_token
    const count = async (key: string) =>
      ((await (await as(key, '/api/v1/machines?status=running')).json()) as { _embedded: { machines: unknown[] } })
        ._embedded.machines.length
    // It sees only what it makes; the admin key sees everyone's
    await as(ADMIN, '/api/v1/machines', { method: 'POST', body: JSON.stringify({ memoryMiB: 256 }) })
    expect(await count(agent)).toBe(0)
    const made = await as(agent, '/api/v1/machines', { method: 'POST', body: JSON.stringify({ memoryMiB: 256 }) })
    expect(made.status).toBe(201)
    expect([await count(agent), await count(ADMIN)]).toEqual([1, 2])
  })
})
