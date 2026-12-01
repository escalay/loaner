/** Deploying a new version of a name: the version that serves now stays supervised until the new one takes over. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { commandsRepo } from '../src/features/commands/repo.js'
import { deploymentsRepo } from '../src/features/deployments/repo.js'
import { testDb } from '../src/kit/index.js'

describe('a new version by upload', () => {
  it('keeps the serving app’s start command, and gives it back when the new version fails', async () => {
    const db = await testDb()
    const app = await createApp({ db, env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'deployments-')) } })
    const at = new Date().toISOString()
    await commandsRepo(db).insert({
      id: 'cmd_serving',
      machineId: 'mch_serving',
      cmd: 'npm run start',
      cwd: null,
      state: 'running',
      exitCode: null,
      signal: null,
      interactive: false,
      timeoutSeconds: 0,
      outputBytes: 0,
      startedAt: at,
      endedAt: null,
      endReason: null,
      owner: null,
    })
    const repo = deploymentsRepo(db)
    await repo.insert({
      name: 'focus',
      kind: 'app',
      owner: null,
      status: 'ready',
      step: null,
      error: null,
      framework: 'node',
      machineId: 'mch_serving',
      slug: 'focus',
      port: 3000,
      source: { type: 'archive' },
      env: {},
      ttlMinutes: null,
      memoryMiB: null,
      uploadToken: null,
      uploadExpires: null,
      startCmd: 'npm run start',
      commands: { install: 'cmd_install', start: 'cmd_serving' },
      createdAt: at,
      updatedAt: at,
    })
    const upload = await app.request('/api/v1/deployments/focus/archive', {
      method: 'PUT',
      headers: { 'content-type': 'application/gzip' },
      body: gzipSync(new Uint8Array([0])),
    })
    expect(upload.status).toBe(202)
    expect((await repo.get('focus'))?.commands).toEqual({ start: 'cmd_serving' })
    // This app has no node template, so the new version fails at its machine step
    for (let tries = 0; tries < 100 && (await repo.get('focus'))?.status !== 'failed'; tries++)
      await new Promise((resolve) => setTimeout(resolve, 50))
    expect(await repo.get('focus')).toMatchObject({
      status: 'failed',
      machineId: 'mch_serving',
      commands: { start: 'cmd_serving' },
    })
  })
})

describe('an upload link', () => {
  it('takes code and answers the deployment without a key, for an hour, and nothing else', async () => {
    const db = await testDb()
    const admin = 'admin-key-for-the-upload-link-test'
    const app = await createApp({
      db,
      env: { AUTH: 'keys', ADMIN_KEY: admin, STATE_DIR: mkdtempSync(join(tmpdir(), 'upload-link-')) },
    })
    const made = await app.request('/api/v1/deployments', {
      method: 'POST',
      headers: { authorization: `Bearer ${admin}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'linked-site', upload: true }),
    })
    const card = (await made.json()) as { upload: { url: string; expiresAt: string; send: string } }
    expect(made.status).toBe(201)
    expect(card.upload.url).toMatch(/^http:\/\/localhost\/api\/v1\/uploads\/[A-Za-z0-9]{32}$/)
    expect(card.upload.send).toContain(
      `npx -y loaner-sdk deploy <folder> --upload '${card.upload.url.replace('http://', '')}'`,
    )
    // Only its hash is kept, and a later answer never shows it again
    expect(JSON.stringify(await deploymentsRepo(db).get('linked-site'))).not.toContain(
      card.upload.url.split('/').at(-1),
    )
    const fetched = await app.request('/api/v1/deployments/linked-site', {
      headers: { authorization: `Bearer ${admin}` },
    })
    expect(((await fetched.json()) as { upload?: unknown }).upload).toBeUndefined()

    const sent = await app.request(card.upload.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/gzip' },
      body: gzipSync(new Uint8Array([0])),
    })
    expect([sent.status, ((await sent.json()) as { name: string }).name]).toEqual([202, 'linked-site'])
    const followed = await app.request(card.upload.url)
    expect([followed.status, ((await followed.json()) as { name: string }).name]).toEqual([200, 'linked-site'])

    // The link reaches its own deployment only, and nothing of the API
    expect((await app.request(`${card.upload.url}x`)).status).toBe(404)
    expect((await app.request('/api/v1/deployments/linked-site')).status).toBe(401)
    await deploymentsRepo(db).update('linked-site', { uploadExpires: new Date(Date.now() - 1000).toISOString() })
    const expired = await app.request(card.upload.url)
    expect([expired.status, ((await expired.json()) as { detail: string }).detail]).toEqual([
      404,
      expect.stringContaining('expired'),
    ])
  })
})

describe('an upload link on a server with a public address', () => {
  it('points there, whichever address the deploy was asked through (a gateway, the box itself)', async () => {
    const app = await createApp({
      db: await testDb(),
      env: { PUBLIC_HOST: 'loaner.example.com', STATE_DIR: mkdtempSync(join(tmpdir(), 'upload-public-')) },
    })
    const made = await app.request('http://gateway.example.net/api/v1/deployments', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'public-site', upload: true }),
    })
    const { upload } = (await made.json()) as { upload: { url: string } }
    expect(upload.url).toMatch(/^https:\/\/loaner\.example\.com\/api\/v1\/uploads\/[A-Za-z0-9]{32}$/)
  })
})
