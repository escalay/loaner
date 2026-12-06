import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.js'
import { testDb, type Db } from '../../kit/index.js'
import { stopAllMachines } from '../machines/pool.js'
import { commandSummary } from './tools.js'

type Card = {
  id: string
  status: string
  state: string
  exitCode: number | null
  signal: string | null
  endReason: string | null
  outputBytes: number
  output: { tail: string; bytes: number; complete: boolean }
}
const json = { 'content-type': 'application/json' }

/** A new app over its own database and state folder; the real kernel host, small machines. */
const freshApp = async (db?: Db, stateDir = mkdtempSync(join(tmpdir(), 'commands-'))) => {
  const app = await createApp({ db: db ?? (await testDb()), env: { STATE_DIR: stateDir, MACHINE_MEMORY_MIB: '256' } })
  const call = async <T = Card>(path: string, init: RequestInit = {}) => {
    const res = await app.request(path, { ...init, headers: { ...json, ...(init.headers as Record<string, string>) } })
    return {
      res,
      body: (res.status === 204 || res.status === 304
        ? null
        : await res
            .clone()
            .json()
            .catch(() => null)) as T,
    }
  }
  const machine = (await call<{ id: string }>('/api/v1/machines', { method: 'POST', body: '{}' })).body.id
  const run = (body: object, headers: Record<string, string> = {}) =>
    call(`/api/v1/machines/${machine}/commands`, { method: 'POST', body: JSON.stringify(body), headers })
  return { app, call, run, machine, stateDir }
}

afterAll(() => stopAllMachines('the test ended'), 60_000)

describe('running a command', () => {
  it('answers 201 with the exit code and output when it finishes within the wait', async () => {
    const { run } = await freshApp()
    const { res, body } = await run({ cmd: 'echo hello; echo oops >&2; exit 3' })
    expect(res.status).toBe(201)
    expect(body).toMatchObject({
      status: 'done',
      state: 'exited',
      exitCode: 3,
      output: { tail: 'hello\noops\n', complete: true },
    })
    expect(res.headers.get('location')).toBe(`/api/v1/commands/${body.id}`)
  }, 30_000)

  it('gives a command its env over MCP, on a machine named by its name, and never keeps or lists the values', async () => {
    const { app, call } = await freshApp()
    const name = 'env-box'
    const { id: machine } = (
      await call<{ id: string }>('/api/v1/machines', { method: 'POST', body: JSON.stringify({ name }) })
    ).body
    const secret = 'kept-out-of-every-listing'
    const res = await app.request('/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': 'tools/call',
        'mcp-name': 'run_command',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'run_command',
          arguments: { machine: name, cmd: 'printf %s "$TOKEN" | wc -c', env: { TOKEN: secret } },
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
    })
    const text = await res.text()
    expect(text).toContain(`exited 0`)
    expect(text).toContain(String(secret.length))
    const listed = await call(`/api/v1/commands?machine=${machine}`)
    expect(JSON.stringify(listed.body)).not.toContain(secret)
  }, 30_000)

  it('answers 202 for a long one, and a waiting GET returns as soon as it ends', async () => {
    const { run, call } = await freshApp()
    const started = await run({ cmd: 'echo begun; sleep 3; echo finished', wait: 1 })
    expect(started.res.status).toBe(202)
    // A running command's byte count is the live log's, the same on the card and in its output
    expect(started.body.outputBytes).toBe(6)
    expect(started.body.output).toMatchObject({ bytes: 6, tail: 'begun\n' })
    expect(started.res.headers.get('retry-after')).toBe('5')
    expect(started.body.status).toBe('running')
    const before = Date.now()
    const { body, res } = await call(`/api/v1/commands/${started.body.id}?wait=25`)
    expect(Date.now() - before).toBeLessThan(10_000)
    expect(res.headers.get('preference-applied')).toBe('wait=25')
    expect(body).toMatchObject({
      status: 'done',
      state: 'exited',
      exitCode: 0,
      outputBytes: 15,
      output: { tail: 'begun\nfinished\n' },
    })
  }, 30_000)

  it('runs in a ~ folder like file paths do, and says why a command could not start', async () => {
    const { run } = await freshApp()
    await run({ cmd: 'mkdir -p ~/calc' })
    expect((await run({ cmd: 'pwd', cwd: '~/calc' })).body.output.tail).toBe('/home/user/calc\n')
    const { body } = await run({ cmd: 'pwd', cwd: '/no/such/folder' })
    expect(body.state).toBe('not_started')
    expect((body.output as unknown as { errorLines: { text: string }[] }).errorLines[0]?.text).toContain(
      'could not start',
    )
  }, 30_000)

  it('runs a whole script in one call, with arguments, stopping at its first failing line', async () => {
    const { call } = await freshApp()
    const { body: m } = await call<{ id: string }>('/api/v1/machines', { method: 'POST', body: '{}' })
    const script = (body: Record<string, unknown>) =>
      call<{ state: string; exitCode: number; cmd: string; output: { tail: string }; detail?: string }>(
        `/api/v1/machines/${m.id}/scripts`,
        { method: 'POST', body: JSON.stringify(body) },
      )
    const { res, body } = await script({
      script: 'for f in "$@"; do\n  echo "file: $f"\ndone\necho "it\'s done"',
      args: ['one two', "it's"],
    })
    expect(res.status).toBe(201)
    expect(body).toMatchObject({
      state: 'exited',
      exitCode: 0,
      output: { tail: "file: one two\nfile: it's\nit's done\n" },
    })
    expect(body.cmd).toMatch(/^exec bash -e -o pipefail \/tmp\/scripts\/scr_.*\.sh /)
    const { body: failing } = await script({ script: 'echo before\nfalse\necho after' })
    expect(failing).toMatchObject({ exitCode: 1, output: { tail: 'before\n' } })
    const { body: lenient } = await script({ script: 'false\necho after', failFast: false })
    expect(lenient.output.tail).toBe('after\n')
    const { res: missing, body: why } = await script({ script: 'print(1)', interpreter: 'python3' })
    expect(missing.status).toBe(400)
    expect(why.detail).toContain('python3 is not installed')
  }, 30_000)

  it('points at the error in a failed command’s long output, keeping stdout and stderr in order', async () => {
    const { run, call } = await freshApp()
    const { body } = await run({
      cmd: 'echo start; ls /nope; for i in $(seq 1 3000); do echo "noise line $i"; done; exit 3',
      wait: 25,
    })
    expect(body).toMatchObject({ state: 'exited', exitCode: 3, output: { complete: false } })
    const lines = (body.output as unknown as { errorLines: { offset: number; text: string }[] }).errorLines
    expect(lines).toEqual([{ offset: 6, text: expect.stringContaining('No such file') }])
    const { body: around } = await call<{ text: string }>(`/api/v1/commands/${body.id}/output?offset=0&limit=200`)
    expect(around.text).toMatch(/^start\nls: .*No such file.*\nnoise line 1\n/)
    // A command that worked carries none
    const { body: fine } = await run({ cmd: 'echo error is just a word here' })
    expect(fine.output).not.toHaveProperty('errorLines')
  }, 30_000)

  it('stops a command at its timeout, children included', async () => {
    const { run, call } = await freshApp()
    const { body } = await run({ cmd: 'sleep 100 & sleep 100 & wait', timeoutSeconds: 1, wait: 10 })
    expect(body).toMatchObject({ status: 'done', state: 'timed_out', signal: 'TERM' })
    const left = await run({ cmd: 'ps -e -o comm | grep -c "^sleep" || true' })
    expect(left.body.output.tail.trim()).toBe('0')
    expect((await call(`/api/v1/commands/${body.id}`)).body.endReason).toContain('1 s timeout')
  }, 30_000)

  it('stops a command on request, and says so', async () => {
    const { run, call } = await freshApp()
    const { body } = await run({ cmd: 'sleep 100', wait: 0 })
    const { body: stopped } = await call(`/api/v1/commands/${body.id}/signal`, {
      method: 'POST',
      body: JSON.stringify({ signal: 'INT' }),
    })
    // A slow runner may not end it within the grace, so the stop escalates to KILL (#26): either way it says which
    expect(stopped).toMatchObject({ status: 'done', state: 'killed', signal: expect.stringMatching(/^(INT|KILL)$/) })
    // A running command links how to cancel it (an empty POST sends TERM), as the MCP Tasks extension follows
    const { body: other } = await run({ cmd: 'sleep 100', wait: 0 })
    const cancel = (other as unknown as { _links: { cancel: { href: string } } })._links.cancel.href
    expect(cancel).toMatch(/\/signal$/)
    const { body: cancelled } = await call(new URL(cancel).pathname, { method: 'POST', body: '{}' })
    expect(cancelled).toMatchObject({ state: 'killed', signal: expect.stringMatching(/^(TERM|KILL)$/) })
  }, 30_000)

  it('keeps every byte of a large output, readable by offset', async () => {
    const { run, call } = await freshApp()
    const { body } = await run({
      cmd: 'for i in $(seq 1 40000); do echo "line $i of the flood"; done',
      wait: 25,
      timeoutSeconds: 120,
    })
    expect(body.state).toBe('exited')
    expect(body.output.complete).toBe(false)
    let offset = 0
    let text = ''
    for (;;) {
      const { body: slice } = await call<{ text: string; nextOffset: number; eof: boolean; skipped: number }>(
        `/api/v1/commands/${body.id}/output?offset=${offset}&limit=200000`,
      )
      expect(slice.skipped).toBe(0)
      text += slice.text
      offset = slice.nextOffset
      if (slice.eof) break
    }
    const lines = text.trimEnd().split('\n')
    expect(lines).toHaveLength(40_000)
    expect(lines[39_999]).toBe('line 40000 of the flood')
    expect(text.length).toBe(body.output.bytes)
  }, 120_000)

  it('runs once when a POST is retried with the same Idempotency-Key', async () => {
    const { run, call, machine } = await freshApp()
    const key = { 'idempotency-key': 'retry-1' }
    const first = await run({ cmd: 'echo once >> ~/count' }, key)
    const again = await run({ cmd: 'echo once >> ~/count' }, key)
    expect(again.res.headers.get('idempotent-replayed')).toBe('true')
    expect(again.body.id).toBe(first.body.id)
    expect((await call(`/api/v1/machines/${machine}/files?path=~/count`)).body).toMatchObject({ content: 'once\n' })
  }, 30_000)

  it('answers a prompt through its stdin', async () => {
    const { run, call } = await freshApp()
    const { body } = await run({ cmd: 'printf "name? "; read name; echo "hi $name"', interactive: true, wait: 1 })
    expect(body.state).toBe('running')
    await call(`/api/v1/commands/${body.id}/input`, { method: 'POST', body: JSON.stringify({ data: 'ada\n' }) })
    const { body: done } = await call(`/api/v1/commands/${body.id}?wait=10`)
    expect(done).toMatchObject({ state: 'exited', output: { tail: 'name? hi ada\n' } })
  }, 30_000)

  it('says plainly why input is refused to a command that is not interactive', async () => {
    const { run, call } = await freshApp()
    const { body } = await run({ cmd: 'sleep 5', wait: 0 })
    const { res, body: problem } = await call<{ detail: string }>(`/api/v1/commands/${body.id}/input`, {
      method: 'POST',
      body: JSON.stringify({ data: 'x' }),
    })
    expect(res.status).toBe(409)
    expect(problem.detail).toContain('interactive: true')
  }, 30_000)

  it('ends a running command as lost when its machine is deleted', async () => {
    const { run, call, machine } = await freshApp()
    const { body } = await run({ cmd: 'sleep 100', wait: 0 })
    await call(`/api/v1/machines/${machine}`, { method: 'DELETE' })
    expect((await call(`/api/v1/commands/${body.id}`)).body).toMatchObject({
      status: 'failed',
      state: 'lost',
      endReason: 'its machine ended: deleted',
    })
    expect((await run({ cmd: 'true' })).res.status).toBe(410)
  }, 30_000)

  it('answers 304 to a poll whose ETag still matches', async () => {
    const { run, call } = await freshApp()
    const { body } = await run({ cmd: 'echo done' })
    const first = await call(`/api/v1/commands/${body.id}`)
    const etag = first.res.headers.get('etag')!
    expect((await call(`/api/v1/commands/${body.id}`, { headers: { 'if-none-match': etag } })).res.status).toBe(304)
  }, 30_000)
})

describe('following output', () => {
  it('follows a running command over SSE and resumes after a disconnect without a gap', async () => {
    const { run, app } = await freshApp()
    const { body } = await run({ cmd: 'for i in 1 2 3 4 5 6; do echo "tick $i"; sleep 0.4; done', wait: 0 })
    const url = `/api/v1/commands/${body.id}/output`
    const reader = (await app.request(url, { headers: { accept: 'text/event-stream' } })).body!.getReader()
    let raw = ''
    while (!raw.includes('tick 2')) raw += new TextDecoder().decode((await reader.read()).value)
    await reader.cancel()
    const events = (text: string) =>
      text
        .split('\n\n')
        .filter((b) => b.includes('event: output') || b.includes('event: end'))
        .map((b) => ({
          event: /event: (\w+)/.exec(b)?.[1],
          id: /id: (\d+)/.exec(b)?.[1],
          data: JSON.parse(/data: (.*)/.exec(b)?.[1] ?? '{}'),
        }))
    const first = events(raw)
    const resumed = events(
      await (
        await app.request(url, { headers: { accept: 'text/event-stream', 'last-event-id': first.at(-1)!.id! } })
      ).text(),
    )
    const output = [...first, ...resumed]
      .filter((e) => e.event === 'output')
      .map((e) => e.data.text)
      .join('')
    expect(output).toBe([1, 2, 3, 4, 5, 6].map((i) => `tick ${i}\n`).join(''))
    expect(resumed.at(-1)).toMatchObject({ event: 'end', data: { state: 'exited', exitCode: 0 } })
  }, 30_000)

  it('serves the whole log as text, and a range of it', async () => {
    const { run, app } = await freshApp()
    const { body } = await run({ cmd: 'printf 0123456789' })
    const url = `/api/v1/commands/${body.id}/output`
    expect(await (await app.request(url, { headers: { accept: 'text/plain' } })).text()).toBe('0123456789')
    const part = await app.request(url, { headers: { accept: 'text/plain', range: 'bytes=4-' } })
    expect([part.status, part.headers.get('content-range'), await part.text()]).toEqual([206, 'bytes 4-9/10', '456789'])
  }, 30_000)

  it('waits for new output when asked, and says why an answer is empty', async () => {
    const { run, call } = await freshApp()
    const { body } = await run({ cmd: 'sleep 1; echo late', wait: 0 })
    const { body: slice } = await call<{ text: string }>(`/api/v1/commands/${body.id}/output?offset=0&wait=10`)
    expect(slice.text).toBe('late\n')
    const { body: none } = await call<{ text: string; note: string }>(`/api/v1/commands/${body.id}/output?offset=5`)
    expect(none.note).toBeTruthy()
  }, 30_000)
})

describe('after a restart', () => {
  it('marks what was running as lost, with the reason, and keeps its output readable', async () => {
    const db = await testDb()
    const first = await freshApp(db)
    const { body } = await first.run({ cmd: 'echo before; sleep 100', wait: 1 })
    expect(body.state).toBe('running')
    // A new app over the same database and folder stands in for a restarted server
    const second = await freshApp(db, first.stateDir)
    const { body: after } = await second.call(`/api/v1/commands/${body.id}`)
    expect(after).toMatchObject({ status: 'failed', state: 'lost', endReason: 'the server restarted while it ran' })
    const machine = (await second.call<{ status: string; endReason: string }>(`/api/v1/machines/${first.machine}`)).body
    expect(machine).toMatchObject({ status: 'lost', endReason: 'the server restarted' })
    const { body: output } = await second.call<{ text: string }>(`/api/v1/commands/${body.id}/output?offset=0`)
    expect(output.text).toBe('before\n')
  }, 30_000)
})

describe('the command summary', () => {
  const card = (cmd: string, durationMs: number, exitCode = 0) =>
    ({
      id: 'cmd_1',
      machineId: 'mch_1',
      cmd,
      state: 'exited',
      status: 'done',
      exitCode,
      signal: null,
      endReason: null,
      durationMs,
      output: { tail: 'ok\n', bytes: 3, complete: true },
    }) as never

  it('suggests a snapshot after an install that took over a minute and worked', () => {
    expect(commandSummary(card('sudo apt-get install -y fuse3 libssl3t64', 104_000))).toContain('save_snapshot')
    expect(commandSummary(card('cargo build --release', 173_000))).toContain('fromSnapshot')
  })

  it('stays quiet for quick installs, failed ones, and long jobs that install nothing', () => {
    expect(commandSummary(card('apt-get install -y jq', 8_000))).not.toContain('save_snapshot')
    expect(commandSummary(card('apt-get install -y nope', 90_000, 100))).not.toContain('save_snapshot')
    expect(commandSummary(card('pytest -x', 300_000))).not.toContain('save_snapshot')
  })
})
