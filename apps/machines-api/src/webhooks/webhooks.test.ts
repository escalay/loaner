import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { createEvents } from '../events/index.js'
import { testDb } from '../kit/index.js'
import { createWebhooks, timerJobs, verifySignature, type DeliveryJob } from './index.js'

/** A receiver that answers with the statuses given, in turn, and keeps what it got. */
const receiver = (statuses: number[]) => {
  const got: { headers: Headers; body: string }[] = []
  const app = new Hono().post('/hook', async (c) => {
    got.push({ headers: c.req.raw.headers, body: await c.req.text() })
    return c.body(null, (statuses[got.length - 1] ?? 200) as 200)
  })
  return { got, fetch: (url: string, init: RequestInit) => Promise.resolve(app.request(url, init)) }
}

const setup = async (statuses: number[], options: { backoffSeconds?: number[]; disableAfter?: number } = {}) => {
  const db = await testDb()
  const events = await createEvents(db)
  const hook = receiver(statuses)
  let webhooks!: Awaited<ReturnType<typeof createWebhooks>>
  const jobs = timerJobs<DeliveryJob>((job) => webhooks.deliver(job.deliveryId))
  webhooks = await createWebhooks({ db, events, jobs, fetch: hook.fetch, backoffSeconds: [0.05, 0.05], ...options })
  return { events, webhooks, hook }
}
const settle = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms))

describe('the webhooks part', () => {
  it('posts the events it wants, signed so the receiver can check them', async () => {
    const { events, webhooks, hook } = await setup([200])
    const { secret } = await webhooks.subscribe({ url: 'http://receiver.test/hook', types: ['build.ended'] })
    await events.emit('build.started')
    const ended = await events.emit('build.ended', { subject: 'b1', data: { status: 'done' } })
    await settle()
    expect(hook.got).toHaveLength(1)
    const [{ headers, body }] = hook.got as [{ headers: Headers; body: string }]
    expect(JSON.parse(body)).toMatchObject({
      type: 'build.ended',
      timestamp: ended.at,
      data: { seq: ended.seq, subject: 'b1', data: { status: 'done' } },
    })
    expect(headers.get('webhook-id')).toBe(ended.id)
    expect(await verifySignature(secret, headers, body)).toBe(true)
    expect(await verifySignature(secret, headers, `${body} `)).toBe(false)
  })

  it('tries again after a failure, and records each attempt', async () => {
    const { events, webhooks, hook } = await setup([500, 200])
    const { webhook } = await webhooks.subscribe({ url: 'http://receiver.test/hook' })
    await events.emit('build.ended')
    await settle()
    expect(hook.got).toHaveLength(2)
    const [delivery] = await webhooks.deliveries(webhook.id)
    expect(delivery).toMatchObject({ status: 'delivered', attempt: 2, responseStatus: 200 })
  })

  it('gives a delivery up after its attempts, and switches a webhook off that keeps failing', async () => {
    const { events, webhooks } = await setup([500, 500, 500, 500, 500, 500], { disableAfter: 2 })
    const { webhook } = await webhooks.subscribe({ url: 'http://receiver.test/hook', types: ['build.ended'] })
    await events.emit('build.ended')
    await settle()
    expect((await webhooks.deliveries(webhook.id))[0]).toMatchObject({
      status: 'failed',
      attempt: 3,
      lastError: 'answered 500',
    })
    await events.emit('build.ended')
    await settle()
    expect((await webhooks.get(webhook.id))?.disabledAt).not.toBeNull()
    expect((await events.read({ types: ['webhook.disabled'] })).events).toHaveLength(1)
  })

  it('keeps one owner’s events from another’s webhook', async () => {
    const { events, webhooks, hook } = await setup([])
    await webhooks.subscribe({ url: 'http://receiver.test/hook', owner: 'ana' })
    await events.emit('build.ended', { owner: 'bo' })
    await events.emit('build.ended', { owner: 'ana' })
    await settle()
    expect(hook.got).toHaveLength(1)
  })

  it('sends again, after a restart, what was due', async () => {
    const db = await testDb()
    const hook = receiver([200])
    // The first server stored the delivery, then stopped before its timer ran: the outbox still has it
    const before = await createWebhooks({
      db,
      events: await createEvents(db),
      jobs: { send: async () => undefined },
      fetch: hook.fetch,
    })
    await before.subscribe({ url: 'http://receiver.test/hook' })
    const events = await createEvents(db)
    const stopped = await createWebhooks({ db, events, jobs: { send: async () => undefined }, fetch: hook.fetch })
    await events.emit('build.ended')
    void stopped
    let after!: Awaited<ReturnType<typeof createWebhooks>>
    after = await createWebhooks({
      db,
      events: await createEvents(db),
      jobs: timerJobs<DeliveryJob>((job) => after.deliver(job.deliveryId)),
      fetch: hook.fetch,
    })
    expect(await after.sweep()).toBe(1)
    await settle()
    expect(hook.got).toHaveLength(1)
  })
})
