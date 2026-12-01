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
