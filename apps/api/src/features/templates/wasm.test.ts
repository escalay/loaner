/**
 * Templates on wasm: a Dockerfile FROM alpine with RUN and ENV is built into a snapshot, and a machine from it has
 * the file and the variable, as do its forks. One FROM another image is refused with the way out.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.js'
import { testDb } from '../../kit/index.js'
import { stopAllMachines } from '../machines/pool.js'

afterAll(() => stopAllMachines('the test ended'), 60_000)

describe('a wasm template', () => {
  it('starts machines with what its RUN made and its ENV set, forks included', async () => {
    const app = await createApp({
      db: await testDb(),
      env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'wasm-template-')), MACHINE_MEMORY_MIB: '256' },
    })
    const call = async (path: string, init: { method?: string; body?: unknown } = {}) => {
      const res = await app.request(path, {
        method: init.method ?? 'GET',
        headers: { 'content-type': 'application/json' },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      })
      return { status: res.status, body: (res.status === 204 ? {} : await res.json()) as Record<string, any> }
    }
    const refused = await call('/api/v1/templates', {
      method: 'POST',
      body: { name: 'py', runtime: 'wasm', dockerfile: 'FROM python:3.13-slim\nRUN pip install pandas' },
    })
    expect(refused.status).toBe(202)
    const failed = await call('/api/v1/templates/py?wait=25')
    expect(failed.body).toMatchObject({
      status: 'failed',
      runtime: 'wasm',
      error: expect.stringContaining('FROM debian or FROM alpine'),
    })

    const made = await call('/api/v1/templates', {
      method: 'POST',
      body: {
        name: 'greeter',
        runtime: 'wasm',
        memoryMiB: 512,
        dockerfile: 'FROM alpine\nRUN echo "hello from the template" > /opt/greeting\nENV GREETING_FILE=/opt/greeting',
      },
    })
    expect(made.status).toBe(202)
    let template = made.body
    for (let tries = 0; template.status === 'building' && tries < 12; tries++)
      template = (await call('/api/v1/templates/greeter?wait=25')).body
    expect(template).toMatchObject({ status: 'ready', runtime: 'wasm', distro: 'alpine', memoryMiB: 512 })

    const machine = (await call('/api/v1/machines', { method: 'POST', body: { template: 'greeter' } })).body
    expect(machine).toMatchObject({ runtime: 'wasm', template: 'greeter', memoryMiB: 512 })
    const read = await call(`/api/v1/machines/${machine.id}/commands`, {
      method: 'POST',
      body: { cmd: 'cat "$GREETING_FILE"' },
    })
    expect(read.body).toMatchObject({ exitCode: 0, output: { tail: 'hello from the template\n' } })
    const forked = await call(`/api/v1/machines/${machine.id}/fork`, {
      method: 'POST',
      body: { commands: ['cat "$GREETING_FILE"'] },
    })
    expect(JSON.stringify(forked.body)).toContain('hello from the template')
  }, 300_000)
})
