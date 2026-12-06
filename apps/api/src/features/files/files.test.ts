import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.js'
import { testDb } from '../../kit/index.js'
import { stopAllMachines } from '../machines/pool.js'
import { NO_MATCH } from './edit.js'

let call: <T = Record<string, unknown>>(path: string, init?: RequestInit) => Promise<{ res: Response; body: T }>
let raw: (path: string, init?: RequestInit) => Promise<Response>
let files = ''

beforeAll(async () => {
  const app = await createApp({
    db: await testDb(),
    env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'files-')), MACHINE_MEMORY_MIB: '256' },
  })
  raw = async (path, init = {}) => app.request(path, init)
  call = async (path, init = {}) => {
    const res = await app.request(path, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init.headers as Record<string, string>) },
    })
    return { res, body: (await res.json()) as never }
  }
  const { body } = await call<{ id: string }>('/api/v1/machines', { method: 'POST', body: '{}' })
  files = `/api/v1/machines/${body.id}`
  await call(`${files}/files?path=~/app/main.py`, {
    method: 'PUT',
    body: JSON.stringify({ content: 'def login():\n    return False\n\ndef logout():\n    return False\n' }),
  })
}, 30_000)
afterAll(() => stopAllMachines('the test ended'), 60_000)

const edit = (body: unknown, headers: Record<string, string> = {}) =>
  call<{ detail?: string; snippets?: { startLine: number; text: string }[]; etag?: string }>(
    `${files}/files?path=~/app/main.py`,
    { method: 'PATCH', body: JSON.stringify(body), headers },
  )

describe('files', () => {
  it('reads some lines of a file with the count, and an etag', async () => {
    const { res, body } = await call<{ content: string; startLine: number; totalLines: number; etag: string }>(
      `${files}/files?path=~/app/main.py&lines=4-5`,
    )
    expect(body).toMatchObject({ content: 'def logout():\n    return False\n', startLine: 4, totalLines: 5 })
    expect(res.headers.get('etag')).toBe(`"${body.etag}"`)
  })

  it('edits one exact piece of text, refuses missing or repeated text in the tool’s words, and an outdated etag', async () => {
    const { body: before } = await call<{ etag: string }>(`${files}/files?path=~/app/main.py`)
    const missing = await edit({ edits: [{ oldText: 'return True', newText: 'x' }] })
    expect([missing.res.status, missing.body.detail]).toEqual([422, NO_MATCH])
    const repeated = await edit({ edits: [{ oldText: 'return False', newText: 'return True' }] })
    expect(repeated.res.status).toBe(422)
    expect(repeated.body.detail).toContain('Found 2 matches')
    const done = await edit(
      { edits: [{ oldText: 'def login():\n    return False', newText: 'def login():\n    return True' }] },
      { 'if-match': `"${before.etag}"` },
    )
    expect(done.res.status).toBe(200)
    // Success says so plainly: every edit applied, how many places changed
    expect(done.body).toMatchObject({ ok: true, applied: 1, replacements: 1 })
    expect(done.body.snippets?.[0]).toMatchObject({ startLine: 1 })
    expect(done.body.snippets?.[0]?.text).toContain('return True')
    // The etag it read before is out of date now
    const stale = await edit({ insertAfterLine: 0, text: '# top' }, { 'if-match': `"${before.etag}"` })
    expect(stale.res.status).toBe(409)
    expect(stale.body.detail).toContain('changed since you read it')
  })

  it('finds lines by pattern and files by glob, skipping node_modules', async () => {
    await call(`${files}/files/batch`, {
      method: 'POST',
      body: JSON.stringify({
        files: [
          { path: '~/app/lib/util.py', content: 'TODO: tidy\n' },
          { path: '~/app/node_modules/dep/index.js', content: 'TODO: vendored\n' },
          { path: '~/app/notes.md', content: 'nothing here\n' },
        ],
      }),
    })
    const { body: lines } = await call<{ matches: { path: string; line: number; text: string }[] }>(
      `${files}/search?path=~/app&pattern=TODO`,
    )
    expect(lines.matches).toEqual([{ path: 'lib/util.py', line: 1, text: 'TODO: tidy' }])
    const { body: named } = await call<{ files: string[] }>(`${files}/search?path=~/app&glob=*.py`)
    expect(named.files.sort()).toEqual(['lib/util.py', 'main.py'])
  })

  it('writes many files with a result each', async () => {
    const { body } = await call<{ ok: number; failed: number; written: { path: string; problem?: unknown }[] }>(
      `${files}/files/batch`,
      {
        method: 'POST',
        body: JSON.stringify({
          files: [
            { path: '~/batch/a.txt', content: 'a' },
            { path: '/proc/not-writable', content: 'b' },
          ],
        }),
      },
    )
    expect([body.ok, body.failed]).toEqual([1, 1])
    expect(body.written[1]?.problem).toBeDefined()
  })

  it('downloads a folder as tar.gz and unpacks it elsewhere', async () => {
    const archive = await raw(`${files}/archive?path=~/app/lib`)
    expect(archive.headers.get('content-type')).toBe('application/gzip')
    const bytes = new Uint8Array(await archive.arrayBuffer())
    const put = await raw(`${files}/archive?path=~/copy`, {
      method: 'PUT',
      body: bytes,
      headers: { 'content-type': 'application/gzip' },
    })
    expect(put.status).toBe(200)
    const { body } = await call<{ content: string }>(`${files}/files?path=~/copy/lib/util.py`)
    expect(body.content).toBe('TODO: tidy\n')
  })
})

describe('copying between machines', () => {
  type Copied = { from: string; path: string; dest: string; bytes: number; entries: number; detail?: string }
  let other = ''
  let otherId = ''
  const sourceId = () => files.split('/').at(-1)!
  beforeAll(async () => {
    const { body } = await call<{ id: string }>('/api/v1/machines', {
      method: 'POST',
      body: JSON.stringify({ memoryMiB: 512 }),
    })
    otherId = body.id
    other = `/api/v1/machines/${otherId}`
  }, 30_000)

  it('copies a folder into another machine, merging it into dest', async () => {
    await call(`${other}/files?path=~/dest/kept.txt`, { method: 'PUT', body: JSON.stringify({ content: 'kept\n' }) })
    const { res, body } = await call<Copied>(`${other}/copy`, {
      method: 'POST',
      body: JSON.stringify({ from: sourceId(), path: '~/app', dest: '~/dest' }),
    })
    expect(res.status).toBe(200)
    expect(body).toMatchObject({ from: sourceId(), path: '/home/user/app', dest: '/home/user/dest' })
    expect(body.entries).toBeGreaterThanOrEqual(2)
    const listed = await call<{ entries: { name: string }[] }>(`${other}/dir?path=~/dest`)
    expect(listed.body.entries.map((entry) => entry.name)).toEqual(expect.arrayContaining(['kept.txt', 'main.py']))
    const read = await call<{ content: string }>(`${other}/files?path=~/dest/main.py`)
    expect(read.body.content).toContain('def login()')
  }, 60_000)

  it('copies one file to the same path when dest is left out', async () => {
    const { res, body } = await call<Copied>(`${other}/copy`, {
      method: 'POST',
      body: JSON.stringify({ from: sourceId(), path: '~/app/main.py' }),
    })
    expect([res.status, body.dest]).toEqual([200, '/home/user/app/main.py'])
    expect((await call<{ content: string }>(`${other}/files?path=~/app/main.py`)).body.content).toContain('logout')
  }, 60_000)

  it('says what is missing: a path, or a machine', async () => {
    const missingPath = await call<Copied>(`${other}/copy`, {
      method: 'POST',
      body: JSON.stringify({ from: sourceId(), path: '~/nothing-here' }),
    })
    expect(missingPath.res.status).toBe(404)
    const missingMachine = await call<Copied>(`${other}/copy`, {
      method: 'POST',
      body: JSON.stringify({ from: 'mch_nope', path: '~/app' }),
    })
    expect([missingMachine.res.status, missingMachine.body.detail]).toEqual([
      404,
      expect.stringContaining('No running machine mch_nope of yours'),
    ])
  }, 60_000)

  it('refuses more than 50 MB packed, and says how to get there instead', async () => {
    const big = await call<{ id: string }>(`/api/v1/machines/${otherId}/commands`, {
      method: 'POST',
      body: JSON.stringify({ cmd: 'head -c 52m /dev/urandom > ~/big.bin', wait: 25 }),
    })
    expect(big.res.status).toBe(201)
    const { res, body } = await call<Copied>(`${files}/copy`, {
      method: 'POST',
      body: JSON.stringify({ from: otherId, path: '~/big.bin' }),
    })
    expect([res.status, body.detail]).toEqual([413, expect.stringContaining('over 50 MB')])
  }, 120_000)
})
