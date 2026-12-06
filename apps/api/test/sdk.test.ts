/**
 * The TS SDK (packages/sdk) against a real API, used the way a person's code would: machines, commands followed to
 * the end with their output streamed, scripts, files, a server reached and shared, forks, snapshots, errors, and
 * templates.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loanerClient, LoanerError } from 'loaner-sdk'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { stopAllMachines } from '../src/features/machines/pool.js'
import { SAMPLE_SERVER } from '../src/features/ports/index.js'
import { testDb } from '../src/kit/index.js'

const appWith = async () => {
  const app = await createApp({
    db: await testDb(),
    env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'sdk-')), MACHINE_MEMORY_MIB: '256' },
  })
  return { app, machines: loanerClient({ url: 'http://localhost', fetch: (request) => app.fetch(request) }) }
}

afterAll(() => stopAllMachines('the test ended'), 60_000)

describe('the SDK', () => {
  it('runs commands to the end, streaming what they print, and scripts', async () => {
    const { machines } = await appWith()
    const machine = await machines.create({ labels: { by: 'sdk' } })
    expect(await machine.run('echo hi; exit 3')).toMatchObject({ exitCode: 3, output: 'hi\n', ok: false })
    const pieces: string[] = []
    const counted = await machine.run('for i in 1 2 3; do echo $i; sleep 1; done', {
      onOutput: (text) => pieces.push(text),
    })
    expect([counted.ok, counted.output, pieces.join('')]).toEqual([true, '1\n2\n3\n', '1\n2\n3\n'])
    expect(await machine.script('echo one\nfalse\necho never')).toMatchObject({ exitCode: 1, output: 'one\n' })
    expect((await machines.list({ labels: { by: 'sdk' } })).map((one) => one.id)).toContain(machine.id)
    await machine.delete()
  }, 120_000)

  it('reads, writes, edits, lists, searches and copies files', async () => {
    const { machines } = await appWith()
    const machine = await machines.create()
    await machine.files.writeMany({ '~/app/calc.py': 'def add(a, b):\n    return a - b\n', '~/app/notes.txt': 'x\n' })
    await machine.files.edit('~/app/calc.py', [{ oldText: 'return a - b', newText: 'return a + b' }])
    expect(await machine.files.read('~/app/calc.py')).toBe('def add(a, b):\n    return a + b\n')
    expect((await machine.files.list('~/app')).map((entry) => entry.name).sort()).toEqual(['calc.py', 'notes.txt'])
    expect(await machine.files.search('a \\+ b', { path: '~/app' })).toEqual([
      expect.objectContaining({ path: 'calc.py', line: 2 }),
    ])
    const other = await machines.create()
    expect(await other.files.copyFrom(machine, '~/app', { dest: '~/copied' })).toMatchObject({
      dest: '/home/user/copied',
    })
    expect(await other.files.read('~/copied/calc.py')).toBe('def add(a, b):\n    return a + b\n')
    await other.delete()
    await machine.delete()
  }, 120_000)

  it('waits for a server, calls it, shares it, forks with commands, and snapshots', async () => {
    const { app, machines } = await appWith()
    const machine = await machines.create()
    await machine.start(SAMPLE_SERVER, { timeoutSeconds: 0 })
    expect(await machine.ports.wait(8000, { seconds: 15 })).toBe(true)
    expect(await machine.ports.fetch(8000, '/')).toMatchObject({ status: 200, body: 'hello\n' })
    const url = await machine.ports.share(8000)
    const visited = await app.request(url, { headers: { host: new URL(url).host } })
    expect(await visited.text()).toBe('hello\n')

    await machine.files.write('~/state.txt', 'before\n')
    const copies = await machine.fork({ commands: ['cat ~/state.txt', 'exit 2'] })
    expect(copies.map(({ result }) => [result?.exitCode, result?.output])).toEqual([
      [0, 'before\n'],
      [2, ''],
    ])
    for (const { machine: copy } of copies) await copy.delete()

    const snapshot = await machine.snapshot('sdk-base')
    const copy = await machines.create({ fromSnapshot: snapshot })
    expect(await copy.files.read('~/state.txt')).toBe('before\n')
    await Promise.all([copy.delete(), machine.delete()])
  }, 180_000)

  it('throws the problem the API answered, with what to change', async () => {
    const { machines } = await appWith()
    const error = await machines.get('mch_nothing').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(LoanerError)
    expect(error).toMatchObject({ status: 404, code: 'not_found', detail: expect.stringContaining('No machine') })
  })

  // On wasm: no Docker needed, and a build in seconds (the container build is test/containers.test.ts's)
  it('builds a template and starts machines from it', async () => {
    const { machines } = await appWith()
    const template = await machines.templates.create({
      name: 'sdk-n',
      runtime: 'wasm',
      memoryMiB: 512,
      dockerfile: 'FROM alpine\nRUN echo 7 > /opt/n\nENV N_FILE=/opt/n',
    })
    expect(template).toMatchObject({ status: 'ready', runtime: 'wasm', distro: 'alpine', memoryMiB: 512 })
    const machine = await machines.create({ template: 'sdk-n' })
    expect((await machine.run('cat "$N_FILE"')).output).toBe('7\n')
    await machine.delete()
    await machines.templates.delete('sdk-n')
  }, 120_000)
})
