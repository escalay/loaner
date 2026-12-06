/**
 * The whole API on the container runtime, the way an agent uses it: one server with both drivers, a machine on each,
 * commands, scripts, files, a server inside, forks with a command each, a snapshot, and network rules through the
 * egress gateway. Needs a Docker engine (the one Docker's DOCKER_HOST names, or this box's) and the internet; skipped without an engine.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Docker from 'dockerode'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { dockerDriver } from '../src/drivers/docker/driver.js'
import { unkernelDriver } from '../src/drivers/unkernel/driver.js'
import { SAMPLE_SERVER } from '../src/features/ports/index.js'
import { checkAllDisks, stopAllMachines } from '../src/features/machines/pool.js'
import { testDb } from '../src/kit/index.js'

const engine = await new Docker()
  .ping()
  .then(() => true)
  .catch(() => false)

type Json = Record<string, any>
let call: (path: string, init?: { method?: string; body?: unknown }) => Promise<{ status: number; body: Json }>
const run = async (machine: string, cmd: string, extra: Json = {}) =>
  (await call(`/api/v1/machines/${machine}/commands`, { method: 'POST', body: { cmd, wait: 25, ...extra } })).body

describe.skipIf(!engine)('the container runtime, end to end', () => {
  beforeAll(async () => {
    const app = await createApp({
      db: await testDb(),
      env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'containers-')), MACHINE_MEMORY_MIB: '512', MAX_MACHINES: '8' },
      drivers: [dockerDriver({ namespace: 'loaner-e2e' }), unkernelDriver()],
    })
    call = async (path, init = {}) => {
      const res = await app.request(path, {
        method: init.method ?? 'GET',
        headers: { 'content-type': 'application/json' },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      })
      return { status: res.status, body: res.status === 204 ? {} : ((await res.json()) as Json) }
    }
  }, 300_000)
  afterAll(() => stopAllMachines('the test ended'), 60_000)

  it('lists both runtimes, the container one first, and makes a machine on each', async () => {
    const { body: runtimes } = await call('/api/v1/runtimes')
    expect(runtimes.default).toBe('container')
    expect(runtimes.runtimes.map((one: Json) => one.runtime)).toEqual(['container', 'wasm'])
    const { status, body: box } = await call('/api/v1/machines', { method: 'POST', body: { name: 'e2e-box' } })
    expect([status, box.detail]).toEqual([201, undefined])
    expect(box).toMatchObject({ runtime: 'container', capabilities: { fork: 'files', egress: 'proxy' } })
    const { body: wasm } = await call('/api/v1/machines', { method: 'POST', body: { runtime: 'wasm', memoryMiB: 256 } })
    expect(wasm).toMatchObject({ runtime: 'wasm', capabilities: { fork: 'memory' } })
    // Each runtime's arch is what its programs see, so a binary built on one is known to run there or not
    expect(await run(wasm.id, 'uname -m')).toMatchObject({
      exitCode: 0,
      output: { tail: `${wasm.capabilities.arch}\n` },
    })
    expect(await run(box.id, 'uname -m')).toMatchObject({ exitCode: 0, output: { tail: `${box.capabilities.arch}\n` } })
    expect(box.capabilities).toMatchObject({ kernel: 'shared', fuse: false })
    await call(`/api/v1/machines/${wasm.id}`, { method: 'DELETE' })
    expect(await run(box.id, 'whoami; echo $HOME; sudo -n true && echo sudo-ok')).toMatchObject({
      status: 'done',
      exitCode: 0,
      output: { tail: 'user\n/home/user\nsudo-ok\n' },
    })
  }, 120_000)

  it('runs long commands, scripts, signals and files the same way', async () => {
    const { body: box } = await call('/api/v1/machines?name=e2e-box&status=running')
    const id = box._embedded.machines[0].id
    const slow = await run(id, 'echo begun; sleep 3; echo finished', { wait: 1 })
    expect(slow).toMatchObject({ status: 'running', outputBytes: 6 })
    const { body: done } = await call(`/api/v1/commands/${slow.id}?wait=25`)
    expect(done).toMatchObject({ state: 'exited', exitCode: 0, output: { tail: 'begun\nfinished\n' } })
    const { body: script } = await call(`/api/v1/machines/${id}/scripts`, {
      method: 'POST',
      body: { script: 'echo one\nfalse\necho never', wait: 25 },
    })
    expect(script).toMatchObject({ exitCode: 1, output: { tail: 'one\n' } })
    const sleeper = await run(id, 'sleep 300', { wait: 0, timeoutSeconds: 0 })
    await call(`/api/v1/commands/${sleeper.id}/signal`, { method: 'POST', body: { signal: 'TERM' } })
    const { body: stopped } = await call(`/api/v1/commands/${sleeper.id}?wait=25`)
    expect(stopped).toMatchObject({ status: 'done', state: 'killed', signal: 'TERM' })
    await call(`/api/v1/machines/${id}/files?path=~/app/calc.py`, {
      method: 'PUT',
      body: { content: 'def add(a, b):\n    return a - b\n' },
    })
    const { body: edited } = await call(`/api/v1/machines/${id}/files?path=~/app/calc.py`, {
      method: 'PATCH',
      body: { edits: [{ oldText: 'return a - b', newText: 'return a + b' }] },
    })
    expect(edited).toMatchObject({ ok: true, applied: 1, path: '/home/user/app/calc.py' })
    const { body: found } = await call(`/api/v1/machines/${id}/search?path=~/app&pattern=return%20a`)
    expect(found.matches).toEqual([expect.objectContaining({ path: 'calc.py', line: 2 })])
  }, 120_000)

  it('waits for a server inside, fetches from it, and lists it', async () => {
    const { body: page } = await call('/api/v1/machines?name=e2e-box&status=running')
    const id = page._embedded.machines[0].id
    await run(id, SAMPLE_SERVER, { wait: 0, timeoutSeconds: 0 })
    const { body: port } = await call(`/api/v1/machines/${id}/ports/8000?wait=15`)
    expect(port).toMatchObject({ listening: true })
    const { body: fetched } = await call(`/api/v1/machines/${id}/ports/8000/fetch`, { method: 'POST', body: {} })
    expect(fetched).toMatchObject({ status: 200, body: 'hello\n' })
    const { body: ports } = await call(`/api/v1/machines/${id}/ports`)
    expect(ports.ports).toContainEqual(expect.objectContaining({ port: 8000, command: 'perl' }))
  }, 60_000)

  it('forks copies with their files and a command each, and saves and restores a snapshot', async () => {
    const { body: page } = await call('/api/v1/machines?name=e2e-box&status=running')
    const id = page._embedded.machines[0].id
    const { status, body: forked } = await call(`/api/v1/machines/${id}/fork`, {
      method: 'POST',
      body: { name: 'e2e-try', cwd: '~/app', commands: ['grep -c "a + b" calc.py', 'exit 3'] },
    })
    expect(status).toBe(201)
    expect(forked.forks.map((slot: Json) => [slot.machine.forkedFrom, slot.command.exitCode])).toEqual([
      [id, 0],
      [id, 3],
    ])
    const { body: copies } = await call(`/api/v1/machines?forkedFrom=${id}&status=running`)
    expect(copies._embedded.machines).toHaveLength(2)
    for (const slot of forked.forks) await call(`/api/v1/machines/${slot.id}`, { method: 'DELETE' })
    const { status: savedStatus, body: saved } = await call(`/api/v1/machines/${id}/snapshots`, {
      method: 'POST',
      body: { name: 'e2e-ready' },
    })
    expect(savedStatus).toBe(201)
    const { body: copy } = await call('/api/v1/machines', { method: 'POST', body: { fromSnapshot: saved.id } })
    expect(copy).toMatchObject({ runtime: 'container', fromSnapshot: saved.id })
    expect(await run(copy.id, 'cat ~/app/calc.py')).toMatchObject({
      output: { tail: 'def add(a, b):\n    return a + b\n' },
    })
    const wrong = await call('/api/v1/machines', { method: 'POST', body: { fromSnapshot: saved.id, runtime: 'wasm' } })
    expect([wrong.status, wrong.body.detail]).toEqual([400, expect.stringContaining('saved on container')])
    await call(`/api/v1/machines/${copy.id}`, { method: 'DELETE' })
    expect((await call(`/api/v1/snapshots/${saved.id}`, { method: 'DELETE' })).status).toBe(204)
  }, 120_000)

  it('builds a template in the background and starts machines from it', async () => {
    const made = await call('/api/v1/templates', {
      method: 'POST',
      body: { name: 'e2e-jq', dockerfile: 'FROM alpine:3.24\nRUN apk add --no-cache jq\nENV TOOL=jq\n' },
    })
    expect([made.status, made.body.status]).toEqual([202, 'building'])
    // While it builds, a machine from it is told to wait
    const early = await call('/api/v1/machines', { method: 'POST', body: { template: 'e2e-jq' } })
    expect([early.status, early.body.detail]).toEqual([409, expect.stringContaining('still building')])
    let template = made.body
    while (template.status === 'building') template = (await call('/api/v1/templates/e2e-jq?wait=25')).body
    expect(template).toMatchObject({ status: 'ready', distro: 'alpine' })
    const { status, body: box } = await call('/api/v1/machines', { method: 'POST', body: { template: 'e2e-jq' } })
    expect([status, box.template, box.distro]).toEqual([201, 'e2e-jq', 'alpine'])
    expect(await run(box.id, 'echo \'{"a": 1}\' | $TOOL .a; whoami')).toMatchObject({ output: { tail: '1\nuser\n' } })
    const wasm = await call('/api/v1/machines', { method: 'POST', body: { template: 'e2e-jq', runtime: 'wasm' } })
    expect([wasm.status, wasm.body.detail]).toEqual([409, expect.stringContaining('built for container machines')])
    await call(`/api/v1/machines/${box.id}`, { method: 'DELETE' })
    expect((await call('/api/v1/templates/e2e-jq', { method: 'DELETE' })).status).toBe(204)
  }, 600_000)

  it('reports its own memory and CPUs, warns when its disk fills, and stops it past its limit', async () => {
    const { body: box } = await call('/api/v1/machines', {
      method: 'POST',
      body: { memoryMiB: 512, cpus: 2, diskMiB: 512 },
    })
    const { body: stats } = await call(`/api/v1/machines/${box.id}/stats`)
    expect(stats.memory.totalBytes).toBe(512 * 2 ** 20)
    expect(stats.cpu).toMatchObject({ count: 2, load: null })
    expect(stats.uptimeSeconds).toBeLessThan(60)
    // sync: the count reads what reached the disk, and a slow one may still hold the write
    await run(box.id, 'head -c 480M /dev/zero > ~/big && sync')
    await checkAllDisks()
    const { body: low } = await call(`/api/v1/machines/${box.id}`)
    expect(low.disk.usedBytes).toBeGreaterThan(470 * 2 ** 20)
    const { body: feed } = await call(`/api/v1/events?after=0&type=machine.disk_low&machine=${box.id}`)
    expect(feed.events).toHaveLength(1)
    await run(box.id, 'head -c 100M /dev/zero > ~/more && sync')
    await checkAllDisks()
    const { body: full } = await call(`/api/v1/machines/${box.id}`)
    expect(full).toMatchObject({ status: 'stopped', stopReason: 'disk_full', disk: null })
    expect(full.endReason).toContain('past its 512 MiB')
  }, 120_000)

  it('reaches only what the network rules allow, says what it refused, and changes them live', async () => {
    const { body: box } = await call('/api/v1/machines', {
      method: 'POST',
      body: { network: { mode: 'allowlist', allow: ['deb.debian.org'] } },
    })
    // apt goes through the same proxy as curl: one request to the mirror shows it allowed, without an install
    const mirror = await run(box.id, 'curl -s -o /dev/null -w "%{http_code}" http://deb.debian.org/debian/dists/')
    expect(mirror.output.tail).toBe('200')
    const refused = await run(box.id, 'curl -s -o /dev/null -w "%{http_code}" https://example.com/')
    expect(refused.output.tail).toBe('000')
    expect(refused.networkDenials).toContainEqual(expect.objectContaining({ host: 'example.com', port: 443 }))
    await call(`/api/v1/machines/${box.id}`, {
      method: 'PATCH',
      body: { network: { mode: 'allowlist', allow: ['deb.debian.org', 'example.com'] } },
    })
    expect((await run(box.id, 'curl -s -o /dev/null -w "%{http_code}" https://example.com/')).output.tail).toBe('200')
    const { body: offline } = await call('/api/v1/machines', { method: 'POST', body: { network: { mode: 'off' } } })
    expect((await run(offline.id, 'curl -s -m 5 https://example.com/ || echo unreachable')).output.tail).toContain(
      'unreachable',
    )
  }, 120_000)
})
