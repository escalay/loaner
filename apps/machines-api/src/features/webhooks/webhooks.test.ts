import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.js'
import { testDb } from '../../kit/index.js'
import { verifySignature } from '../../kit/webhooks/index.js'
import { stopAllMachines } from '../machines/pool.js'

afterAll(() => stopAllMachines('the test ended'), 60_000)

const freshApp = async (env: Record<string, string> = {}) => {
  const app = await createApp({
    db: await testDb(),
    env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'webhooks-')), MACHINE_MEMORY_MIB: '256', ...env },
  })
  return async <T = Record<string, unknown>>(path: string, init: RequestInit = {}) => {
    const res = await app.request(path, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init.headers as Record<string, string>) },
    })
    return { res, body: (res.status === 204 ? null : await res.json()) as T }
  }
}

describe('webhooks', () => {
  it('posts a machine’s stop to a URL, signed with the secret it showed once', async () => {
    const got: { headers: Headers; body: string }[] = []
    const server = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        got.push({ headers: new Headers(req.headers as Record<string, string>), body })
        res.writeHead(204).end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`
    const call = await freshApp()
    const made = await call<{ id: string; secret: string }>('/api/v1/webhooks', {
      method: 'POST',
      body: JSON.stringify({ url, types: ['machine.stopped'] }),
      headers: { 'idempotency-key': 'one' },
    })
    expect(made.res.status).toBe(201)
    expect(made.body.secret).toMatch(/^whsec_/)
    // The secret is never shown twice, not even to a retry
    const again = await call<{ code: string }>('/api/v1/webhooks', {
      method: 'POST',
      body: JSON.stringify({ url, types: ['machine.stopped'] }),
      headers: { 'idempotency-key': 'one' },
    })
    expect([again.res.status, again.body.code]).toEqual([409, 'shown_once'])

    const { body: machine } = await call<{ id: string }>('/api/v1/machines', { method: 'POST', body: '{}' })
    await call(`/api/v1/machines/${machine.id}`, { method: 'DELETE' })
    for (let tries = 0; !got.length && tries < 50; tries++) await new Promise((resolve) => setTimeout(resolve, 100))
    server.close()
    expect(got).toHaveLength(1)
    const [{ headers, body }] = got as [{ headers: Headers; body: string }]
    expect(JSON.parse(body)).toMatchObject({
      type: 'machine.stopped',
      data: { subject: machine.id, data: { stopReason: 'requested' } },
    })
    expect(await verifySignature(made.body.secret, headers, body)).toBe(true)
    const { body: log } = await call<{ deliveries: { status: string; responseStatus: number }[] }>(
      `/api/v1/webhooks/${made.body.id}/deliveries`,
    )
    expect(log.deliveries).toEqual([expect.objectContaining({ status: 'delivered', responseStatus: 204 })])
  }, 30_000)

  it('is a switch an owner can turn off', async () => {
    const call = await freshApp({ FEATURES_OFF: 'webhooks' })
    const { res, body } = await call<{ code: string }>('/api/v1/webhooks')
    expect([res.status, body.code]).toEqual([403, 'feature_disabled'])
  })
})
