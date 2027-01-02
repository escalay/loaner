/** The database behind an artifact: who reads and writes what, writes that can't undo each other, and its limits. */
import { mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProblemError } from '../../kit/index.js'
import { accessTo, checkRules, type Rule, type Viewer } from './rules.js'
import { createDataStore, merged, type Reader } from './store.js'

const link: Viewer = { id: null, level: 'view' }
const ana: Viewer = { id: 'ana', level: 'write' }
const ben: Viewer = { id: 'ben', level: 'write' }
const owner: Viewer = { id: 'owner', level: 'admin' }
const may = (rules: Rule[], viewer: Viewer, path: string) => {
  const { read, write } = accessTo(checkRules(rules), viewer, path)
  return `${read ? 'r' : '-'}${write ? 'w' : '-'}`
}
const all = (rules: Rule[], path: string) => [link, ana, ben, owner].map((viewer) => may(rules, viewer, path)).join(' ')

describe('who may do what', () => {
  it('with no rules: anyone reads, invited people write, and each has a part of their own', () => {
    expect(all([], 'tasks/t1')).toBe('r- rw rw rw')
    expect(all([], 'data/users/ana/notes')).toBe('-- rw -- --')
  })
  it('everyone reads, each writes their own, the owner can tidy', () => {
    const rules: Rule[] = [
      { path: 'votes', read: 'view', write: 'admin' },
      { path: 'votes/{self}', write: 'write' },
    ]
    expect(all(rules, 'votes/ana')).toBe('r- rw r- rw')
    expect(all(rules, 'votes/ana/why/w1')).toBe('r- rw r- rw')
  })
  it('a sign-off nobody else may change, and a box only the owner reads', () => {
    expect(
      all(
        [
          { path: 'signed', read: 'view', write: 'self' },
          { path: 'signed/{self}', write: 'write' },
        ],
        'signed/ana',
      ),
    ).toBe('r- rw r- r-')
    expect(
      all(
        [
          { path: 'ideas', read: 'admin', write: 'self' },
          { path: 'ideas/{self}', write: 'write' },
        ],
        'ideas/ana',
      ),
    ).toBe('-- rw -- r-')
  })
  it('a locked root locks each person’s own part too, until it is opened', () => {
    expect(all([{ path: '', write: 'admin' }], 'data/users/ana/x')).toBe('-- r- -- --')
    expect(
      all(
        [
          { path: '', write: 'admin' },
          { path: 'data/users/{self}', write: 'write' },
        ],
        'data/users/ana/x',
      ),
    ).toBe('-- rw -- --')
  })
  it('first come: whoever makes it keeps it, and the owner can step in', () => {
    const rules = checkRules([{ path: 'seats', read: 'view', write: 'creator' }])
    const free = [link, ana, ben, owner].map((viewer) => accessTo(rules, viewer, 'seats/1').write)
    const anas = [link, ana, ben, owner].map((viewer) => accessTo(rules, viewer, 'seats/1', 'ana').write)
    expect([free, anas]).toEqual([
      [false, true, true, true],
      [false, true, false, true],
    ])
    expect(accessTo(rules, link, 'seats/1', 'ana').read).toBe(true)
  })
  it('a deeper rule wins, and a similar name is another place', () => {
    const rules: Rule[] = [{ path: 'admin', read: 'admin', write: 'admin' }]
    expect(all(rules, 'admin/a')).toBe('-- -- -- rw')
    expect(all(rules, 'administrators/a')).toBe('r- rw rw rw')
  })
  it.each([
    [[{ path: 'a', read: 'admin', write: 'view' }], 'can’t read'],
    [[{ path: 'a', write: 'self' }], '{self}'],
    [[{ path: 'a', read: 'view' }, { path: 'a/{self}' }], 'both'],
    [[{ path: 'a/{self}' }, { path: 'a/x/b', read: 'view' }], 'one person'],
    [[{ path: 'a/../b', read: 'view' }], 'needs a path'],
  ] as [Rule[], string][])('refuses %j', (rules, why) => {
    expect(() => checkRules(rules)).toThrow(why)
  })
})

const fresh = (maxBytes?: number) => {
  const dir = mkdtempSync(join(tmpdir(), 'data-'))
  return { dir, store: createDataStore({ dir, ...(maxBytes ? { maxBytes } : {}) }) }
}
const as = (viewer: Viewer, rules: Rule[] = []): Reader => ({ viewer, rules })
const refusal = (work: () => unknown) => {
  try {
    work()
  } catch (error) {
    const { code, options } = error as ProblemError
    return { code, extensions: options.extensions }
  }
  throw new Error('It was not refused')
}

describe('the store', () => {
  afterEach(() => void vi.useRealTimers())

  it('reads nothing, and makes no file, before the first write', () => {
    const { dir, store } = fresh()
    expect(store.get('page', 'tasks/t1', as(link))).toBeUndefined()
    expect(store.query('page', { collection: 'tasks', limit: 10 }, as(link)).docs).toEqual([])
    expect(existsSync(join(dir, 'page.sqlite'))).toBe(false)
  })

  it('writes a batch whole or not at all', () => {
    const { store } = fresh()
    store.write('page', [{ op: 'set', path: 'tasks/t1', data: { title: 'Call', tags: { a: 1, b: 2 } } }], as(ana))
    const failed = refusal(() =>
      store.write(
        'page',
        [
          { op: 'set', path: 'tasks/t2', data: {} },
          { op: 'update', path: 'tasks/none', data: {} },
        ],
        as(ana),
      ),
    )
    expect(failed.code).toBe('not_found')
    expect(store.get('page', 'tasks/t2', as(ana))).toBeUndefined()
    store.write('page', [{ op: 'merge', path: 'tasks/t1', data: { tags: { a: { __delete__: true }, c: 3 } } }], as(ana))
    expect(store.get('page', 'tasks/t1', as(link))!.data).toEqual({ title: 'Call', tags: { b: 2, c: 3 } })
  })

  it('refuses a change made from an older version, and never uses a version again', () => {
    const { store } = fresh()
    const [first] = store.write('page', [{ op: 'set', path: 'a/1', data: { n: 1 } }], as(ana))
    const strict = { strict: true }
    expect(refusal(() => store.write('page', [{ op: 'set', path: 'a/1', data: {} }], as(ana), strict)).code).toBe(
      'conflict',
    )
    store.write('page', [{ op: 'set', path: 'a/1', data: { n: 2 }, ifVersion: first!.version! }], as(ana), strict)
    expect(
      refusal(() => store.write('page', [{ op: 'set', path: 'a/1', data: {}, ifVersion: first!.version! }], as(ana)))
        .code,
    ).toBe('conflict')
    store.write('page', [{ op: 'delete', path: 'a/1' }], as(ana))
    const [again] = store.write('page', [{ op: 'create', path: 'a/1', data: {} }], as(ana))
    expect(again!.version).toBeGreaterThan(first!.version! + 1)
  })

  it('gives a place to whoever creates it first', () => {
    const { store } = fresh()
    store.write('page', [{ op: 'create', path: 'seats/4', data: { by: 'ana' } }], as(ana))
    const second = refusal(() => store.write('page', [{ op: 'create', path: 'seats/4', data: { by: 'ben' } }], as(ben)))
    expect(second.extensions).toMatchObject({ reason: 'already_exists' })
  })

  it('keeps a taken place with whoever took it, until they give it back', () => {
    const { store } = fresh()
    const rules: Rule[] = [{ path: 'dishes', read: 'view', write: 'creator' }]
    const take = (viewer: Viewer) =>
      store.write('page', [{ op: 'create', path: 'dishes/soup', data: {} }], as(viewer, rules))
    take(ana)
    expect(refusal(() => take(ben)).code).toBe('forbidden')
    expect(
      refusal(() => store.write('page', [{ op: 'set', path: 'dishes/soup', data: {} }], as(ben, rules))).code,
    ).toBe('forbidden')
    expect(refusal(() => store.write('page', [{ op: 'delete', path: 'dishes/soup' }], as(ben, rules))).code).toBe(
      'forbidden',
    )
    store.write('page', [{ op: 'merge', path: 'dishes/soup', data: { note: 'fixed' } }], as(owner, rules))
    expect(store.get('page', 'dishes/soup', as(link, rules))!.by).toBe('ana')
    store.write('page', [{ op: 'delete', path: 'dishes/soup' }], as(ana, rules))
    take(ben)
    expect(store.get('page', 'dishes/soup', as(link, rules))!.by).toBe('ben')
  })

  it('hides what a person may not read from reads and lists, and refuses what they may not write', () => {
    const { store } = fresh()
    store.write('page', [{ op: 'set', path: 'data/users/ana/diary', data: { secret: 1 } }], as(ana))
    expect(store.get('page', 'data/users/ana/diary', as(owner))).toBeUndefined()
    expect(store.query('page', { collection: 'data/users/ana', limit: 10 }, as(ben)).docs).toEqual([])
    expect(store.query('page', { collection: 'data/users/ana', limit: 10 }, as(ana)).docs).toHaveLength(1)
    expect(refusal(() => store.write('page', [{ op: 'set', path: 'tasks/t', data: {} }], as(link))).code).toBe(
      'forbidden',
    )
  })

  it('filters, sorts and pages', () => {
    const { store } = fresh()
    const people = [
      ['a', 31, ['x']],
      ['b', 7, []],
      ['c', 19, ['x', 'y']],
      ['d', undefined, ['y']],
    ] as const
    store.write(
      'page',
      people.map(([id, age, tags]) => ({
        op: 'set' as const,
        path: `p/${id}`,
        data: { ...(age ? { age } : {}), tags },
      })),
      as(ana),
    )
    const ids = (query: object) =>
      store
        .query('page', { collection: 'p', limit: 10, ...query }, as(link))
        .docs.map((doc) => doc.id)
        .join('')
    expect(ids({ where: [{ field: 'age', op: '>', value: 10 }] })).toBe('ac')
    expect(ids({ where: [{ field: 'tags', op: 'array-contains', value: 'x' }] })).toBe('ac')
    expect(ids({ where: [{ field: 'age', op: 'in', value: [7, 19] }] })).toBe('bc')
    expect(ids({ orderBy: { field: 'age', direction: 'desc' } })).toBe('acbd')
    const first = store.query('page', { collection: 'p', limit: 3 }, as(link))
    expect(first.next).toBe('c')
    expect(
      store.query('page', { collection: 'p', limit: 3, after: first.next! }, as(link)).docs.map((d) => d.id),
    ).toEqual(['d'])
  })

  it('stops growing when it is full, and can still shrink', () => {
    const { store } = fresh(2_000)
    const big = { text: 'x'.repeat(1_500) }
    store.write('page', [{ op: 'set', path: 'a/1', data: big }], as(ana))
    expect(refusal(() => store.write('page', [{ op: 'set', path: 'a/2', data: big }], as(ana))).extensions).toEqual({
      reason: 'quota_exceeded',
    })
    store.write('page', [{ op: 'set', path: 'a/1', data: { text: 'small' } }], as(ana))
    store.write('page', [{ op: 'set', path: 'a/2', data: big }], as(ana))
    expect(
      refusal(() => store.write('page', [{ op: 'set', path: 'a/3', data: { text: 'x'.repeat(300_000) } }], as(ana)))
        .code,
    ).toBe('payload_too_large')
  })

  it('goes back to the copy of a day, and old versions stay refused', () => {
    vi.useFakeTimers({ now: new Date('2027-01-02T10:00:00Z') })
    const { store } = fresh()
    store.write('page', [{ op: 'set', path: 'a/1', data: { n: 'friday' } }], as(ana))
    vi.setSystemTime(new Date('2027-01-03T10:00:00Z'))
    const [late] = store.write('page', [{ op: 'set', path: 'a/1', data: { n: 'saturday' } }], as(ana))
    const heard: string[][] = []
    store.listen('page', (paths) => heard.push(paths))
    store.restore('page', '2027-01-03')
    const doc = store.get('page', 'a/1', as(ana))!
    expect(doc.data).toEqual({ n: 'friday' })
    expect(doc.version).toBeGreaterThan(late!.version!)
    expect(heard).toEqual([['a/1']])
    expect(refusal(() => store.restore('page', '2026-01-01')).code).toBe('not_found')
  })

  it('counts itself right through every kind of change, and reads its own writes', () => {
    const { store } = fresh()
    const titles = () => store.query('page', { collection: 'a', limit: 10 }, as(ana)).docs.map((doc) => doc.data.t)
    store.write(
      'page',
      [
        { op: 'set', path: 'a/1', data: { t: 'one' } },
        { op: 'set', path: 'a/2', data: { t: 'two' } },
      ],
      as(ana),
    )
    expect(titles()).toEqual(['one', 'two'])
    store.write(
      'page',
      [
        { op: 'set', path: 'a/1', data: { t: 'longer' } },
        { op: 'delete', path: 'a/2' },
      ],
      as(ana),
    )
    expect(titles()).toEqual(['longer'])
    refusal(() =>
      store.write(
        'page',
        [
          { op: 'set', path: 'a/3', data: {} },
          { op: 'update', path: 'a/none', data: {} },
        ],
        as(ana),
      ),
    )
    expect(store.usage('page')).toMatchObject({ documents: 1, bytes: '{"t":"longer"}'.length })
  })

  it('lets one holder at a time', () => {
    const { store } = fresh()
    expect(store.acquire('page', 'a/1', 'ana', 5_000, as(ana)).acquired).toBe(true)
    expect(store.acquire('page', 'a/1', 'ben', 5_000, as(ben)).acquired).toBe(false)
    expect(store.acquire('page', 'a/1', 'ana', 5_000, as(ana)).acquired).toBe(true)
  })

  it('merges a field called __proto__ as a field like any other', () => {
    const next = merged({}, JSON.parse('{"__proto__":{"admin":true}}') as Record<string, unknown>)
    expect((next as { admin?: boolean }).admin).toBeUndefined()
    expect(({} as { admin?: boolean }).admin).toBeUndefined()
  })
})
