import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { testDb } from '../kit/index.js'
import { createEvents, followEvents, resumeAfter } from './index.js'

describe('the events part', () => {
  it('numbers events in order and reads only those after a seq', async () => {
    const events = await createEvents(await testDb())
    const first = await events.emit('build.started', { subject: 'b1' })
    await events.emit('build.ended', { subject: 'b1', data: { status: 'done' } })
    const page = await events.read({ after: first.seq })
    expect(page.events.map((event) => [event.type, event.data])).toEqual([['build.ended', { status: 'done' }]])
    expect(page.nextAfter).toBe(first.seq + 1)
    expect((await events.read({ after: page.nextAfter })).events).toEqual([])
  })

  it('answers a waiting read the moment an event is added, not at the end of the wait', async () => {
    const events = await createEvents(await testDb())
    const started = Date.now()
    const waiting = events.read({ after: 0 }, { waitSeconds: 10 })
    setTimeout(() => void events.emit('build.ended'), 100)
    const page = await waiting
    expect(page.events).toHaveLength(1)
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  it('gives up a wait with nothing new, and says where to resume', async () => {
    const events = await createEvents(await testDb())
    await events.emit('build.started')
    expect(await events.read({ after: 1 }, { waitSeconds: 0.2 })).toEqual({ events: [], nextAfter: 1 })
  })

  it('filters by type, scope and owner (an owner sees its own and everyone’s)', async () => {
    const events = await createEvents(await testDb())
    await events.emit('machine.running', { subject: 'm1' })
    await events.emit('command.ended', { subject: 'c1', scope: 'm1', owner: 'ana' })
    await events.emit('command.ended', { subject: 'c2', scope: 'm2', owner: 'bo' })
    const subjects = async (query: Parameters<typeof events.read>[0]) =>
      (await events.read(query)).events.map((event) => event.subject)
    expect(await subjects({ scope: 'm1' })).toEqual(['m1', 'c1'])
    expect(await subjects({ types: ['command.ended'] })).toEqual(['c1', 'c2'])
    expect(await subjects({ owner: 'ana' })).toEqual(['m1', 'c1'])
  })

  it('tells listeners after storing, keeps going past one that throws, and stops telling one that left', async () => {
    const events = await createEvents(await testDb())
    const heard: number[] = []
    events.on(() => {
      throw new Error('broken listener')
    })
    const leave = events.on((event) => void heard.push(event.seq))
    await events.emit('a')
    leave()
    await events.emit('b')
    expect(heard).toEqual([1])
  })

  it('prunes past its row cap, oldest first', async () => {
    const events = await createEvents(await testDb(), { maxRows: 2 })
    for (const type of ['a', 'b', 'c']) await events.emit(type)
    await events.prune()
    expect((await events.read({})).events.map((event) => event.type)).toEqual(['b', 'c'])
  })

  it('streams over SSE with each id its seq, and resumes after Last-Event-ID', async () => {
    const events = await createEvents(await testDb())
    for (const type of ['a', 'b', 'c']) await events.emit(type)
    const app = new Hono().get('/events', (c) =>
      followEvents(c, events, { after: resumeAfter(c, undefined) }, { heartbeatMs: 200 }),
    )
    const read = async (headers: Record<string, string>) => {
      const controller = new AbortController()
      const res = await app.request('/events', { headers, signal: controller.signal })
      const reader = res.body!.getReader()
      let text = ''
      while (!text.includes('id: 3')) text += new TextDecoder().decode((await reader.read()).value)
      controller.abort()
      return text
    }
    expect(await read({})).toMatch(/event: a\ndata: .*\nid: 1\n[\s\S]*event: c\ndata: .*\nid: 3\n/)
    const resumed = await read({ 'last-event-id': '2' })
    expect(resumed).not.toContain('event: a')
    expect(resumed).toMatch(/event: c\ndata: .*\nid: 3\n/)
  })
})
