/**
 * Every operation in /openapi.json works sent as the docs show it: its request example as it is, a 2xx answer that
 * fits its schema, and an example for every body and answer, so the docs client never makes one up.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { packFolder } from '../../../packages/sdk/src/pack.js'
import type { Driver } from '../src/drivers/index.js'
import { unkernelDriver } from '../src/drivers/unkernel/driver.js'
import { createApp, VERSION } from '../src/app.js'
import { stopAllMachines } from '../src/features/machines/pool.js'
import { SAMPLE_SERVER } from '../src/features/ports/index.js'
import { hashApiKey, testDb } from '../src/kit/index.js'
import { examplesCheck, examplesRun } from '../src/kit/testing/index.js'

const KEY = 'example-key'
const headers = { authorization: `Bearer ${KEY}` }
/** A container runtime that builds templates at once and boots nothing: the template examples need one. */
const templatesOnly: Driver = {
  name: 'templates-only',
  capabilities: {
    runtime: 'container',
    fork: 'none',
    snapshots: 'none',
    liveNetwork: false,
    console: false,
    egress: 'proxy',
    diskQuota: false,
    templates: true,
    arch: 'x86_64',
    kernel: 'shared',
    fuse: false,
  },
  distros: ['debian'],
  template: async () => ({ distro: 'debian' }),
  boot: async () => {
    throw new Error('this stand-in boots no machines')
  },
  stop: async () => undefined,
}
const STATE_DIR = mkdtempSync(join(tmpdir(), 'machines-examples-'))
/** The updater beside the server, as its heartbeat says: an update request then has someone to carry it out. */
const updaterRuns = () => {
  mkdirSync(join(STATE_DIR, 'updates'), { recursive: true })
  writeFileSync(
    join(STATE_DIR, 'updates', 'updater.json'),
    JSON.stringify({ at: new Date().toISOString(), version: '1.2.1' }),
  )
}
const app = await createApp({
  // A stand-in for the browser, which needs a container machine
  browse: async () => ({
    title: 'Team lunch',
    problems: [],
    tall: { desktop: 900, phone: 1400 },
    pictures: { desktop: new Uint8Array([137, 80, 78, 71]), phone: new Uint8Array([137, 80, 78, 71]) },
  }),
  drivers: [unkernelDriver(), templatesOnly],
  db: await testDb(),
  env: {
    API_KEYS: `tester:${hashApiKey(KEY)}`,
    STATE_DIR,
    DATA_ORIGIN: 'http://host.docker.internal:4400',
    // The newest release, without the network: the next major, so an update has somewhere to go
    LOANER_UPDATE_URL: `data:application/json,${encodeURIComponent(JSON.stringify({ latest: `${Number(VERSION.split('.')[0]) + 1}.0.0` }))}`,
    MACHINE_MEMORY_MIB: '256',
    MAX_MACHINES: '20',
    AUTH: 'keys',
  },
})
afterAll(() => stopAllMachines('the test ended'), 60_000)

const call = async <T = Record<string, unknown>>(method: string, path: string, body?: unknown) => {
  const response = await app.request(path, {
    method,
    headers: { ...headers, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
  return (await response.json()) as T
}
/** The machine's ~/app as a tar.gz, what a person uploads back. */
const archiveOf = async (id: string) =>
  new Uint8Array(
    await (
      await app.request(`/api/v1/machines/${id}/archive?path=${encodeURIComponent('~/app')}`, { headers })
    ).arrayBuffer(),
  )
const doc = async () => (await app.request('/openapi.json', { headers })).json()

describe('the OpenAPI examples', () => {
  it('give every request body and every answer an example that fits its schema', async () => {
    const gaps = examplesCheck(await doc())
    if (process.env.SHOW) console.log(gaps.join('\n'))
    expect(gaps).toEqual([])
  })

  it('work as they are: every operation answers 2xx with an answer that fits its schema', async () => {
    // What the path parameters point at, made the way a person would before trying the docs
    const machine = await call<{ id: string }>('POST', '/api/v1/machines', { name: 'examples', memoryMiB: 256 })
    const doomed = await call<{ id: string }>('POST', '/api/v1/machines', { name: 'examples-doomed', memoryMiB: 256 })
    const run = (cmd: string, more: Record<string, unknown> = {}) =>
      call<{ id: string }>('POST', `/api/v1/machines/${machine.id}/commands`, { cmd, ...more })
    await run(SAMPLE_SERVER, { timeoutSeconds: 0, wait: 0 })
    const reading = await run('cat', { interactive: true, wait: 0 })
    const sleeping = await run('sleep 600', { wait: 0 })
    const ended = await run('echo done', { wait: 25 })
    await call('PUT', `/api/v1/machines/${machine.id}/files?path=${encodeURIComponent('~/app/main.py')}`, {
      content: "print('hello')\n",
    })
    await call('POST', `/api/v1/machines/${machine.id}/ports/8000/wait`, {}).catch(() => undefined)
    const snapshot = await call<{ id: string }>('POST', `/api/v1/machines/${machine.id}/snapshots`, {
      name: 'examples-snapshot',
    })
    await call('POST', '/api/keys', { name: 'examples-key' })
    const key = await call<{ id: string }>('POST', '/api/keys', { name: 'examples-doomed-key' })
    const webhook = await call<{ id: string }>('POST', '/api/v1/webhooks', { url: 'https://example.com/hooks/setup' })
    const doomedHook = await call<{ id: string }>('POST', '/api/v1/webhooks', { url: 'https://example.com/hooks/gone' })
    const doomedSnapshot = await call<{ id: string }>('POST', `/api/v1/machines/${machine.id}/snapshots`, {
      name: 'examples-doomed-snapshot',
    })
    await call('POST', '/api/v1/deployments', { name: 'examples-site', upload: true })
    const linked = await call<{ upload: { url: string } }>('POST', '/api/v1/deployments', {
      name: 'examples-linked',
      upload: true,
    })
    const token = linked.upload.url.split('/').at(-1)!
    const artifact = async (title: string) =>
      (
        await call<{ name: string }>('POST', '/api/v1/artifacts', {
          files: [{ path: 'index.html', content: `<title>${title}</title><h1>Team lunch</h1>` }],
        })
      ).name
    const [lunch, edited, republished, restored, doomedArtifact] = await Promise.all(
      ['Team lunch', 'Edited', 'Republished', 'Restored', 'Doomed'].map(artifact),
    )

    const doomedPerson = await call<{ id: string }>('POST', `/api/v1/artifacts/${lunch}/people`, { name: 'Ben' })

    const looked = await call<{ pictures: { desktop: string } }>('POST', `/api/v1/artifacts/${lunch}/look`)
    const [look, picture] = new URL(looked.pictures.desktop).pathname.split('/').slice(-2)
    const uploading = await call<{ url: string }>('POST', '/api/v1/artifact-uploads', {})
    const site = mkdtempSync(join(tmpdir(), 'examples-site-'))
    writeFileSync(join(site, 'index.html'), '<title>Team lunch</title>')
    // The day the example restores, and something for the others to read
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-02T12:00:00Z') })
    await call('POST', `/api/v1/data/${lunch}/write`, {
      ops: [
        { op: 'set', path: 'tasks/t1', data: { title: 'Call the bank', done: false } },
        { op: 'set', path: 'votes/v1', data: { place: 'soup' } },
      ],
    })
    vi.useRealTimers()

    updaterRuns()
    const answers: Record<string, Record<string, unknown>> = {}
    const failures = await examplesRun(app, await doc(), {
      headers,
      params: { id: machine.id, port: '8000', app: 'python', key: 'webhooks', name: 'examples-key' },
      paramsFor: {
        '/api/v1/machines/{id}': { id: doomed.id },
        '/api/v1/commands/{id}': { id: ended.id },
        '/api/v1/commands/{id}/output': { id: ended.id },
        '/api/v1/commands/{id}/input': { id: reading.id },
        '/api/v1/commands/{id}/signal': { id: sleeping.id },
        '/api/v1/snapshots/{id}': { id: doomedSnapshot.id },
        '/api/keys/{id}': { id: key.id },
        '/api/v1/webhooks/{id}': { id: doomedHook.id },
        '/api/v1/webhooks/{id}/deliveries': { id: webhook.id },
        '/api/v1/webhooks/{id}/test': { id: webhook.id },
        '/api/v1/templates/{name}': { name: 'python' },
        '/api/v1/deployments/{name}': { name: 'examples-site' },
        '/api/v1/deployments/{name}/archive': { name: 'examples-site' },
        '/api/v1/deployments/{name}/logs': { name: 'examples-site' },
        '/api/v1/uploads/{token}': { token },
        '/api/v1/artifacts/{name}': { name: doomedArtifact! },
        '/api/v1/artifacts/{name}/file': { name: lunch! },
        '/api/v1/artifacts/{name}/people': { name: lunch! },
        '/api/v1/artifacts/{name}/people/{person}': { name: lunch!, person: doomedPerson.id },
        '/api/v1/artifacts/{name}/people/{person}/links': { name: lunch!, person: 'me' },
        '/api/v1/artifacts/{name}/look': { name: lunch! },
        '/api/v1/artifact-looks/{id}/{picture}': { id: look!, picture: picture! },
        '/api/v1/urls/{name}/password': { name: lunch! },
        '/api/v1/artifact-uploads/{token}': { token: uploading.url.split('/').at(-1)! },
        '/api/v1/data/{name}': { name: lunch! },
        '/api/v1/data/{name}/document': { name: lunch! },
        '/api/v1/data/{name}/query': { name: lunch! },
        '/api/v1/data/{name}/write': { name: lunch! },
        '/api/v1/data/{name}/rules': { name: lunch! },
        '/api/v1/data/{name}/restore': { name: lunch! },
        '/api/v1/artifacts/{name}/edits': { name: edited! },
        '/api/v1/artifacts/{name}/versions': { name: republished! },
        '/api/v1/artifacts/{name}/restore': { name: restored! },
      },
      bodies: {
        'PUT /api/v1/artifact-uploads/{token}': { type: 'application/gzip', body: await packFolder(site) },
        'PUT /api/v1/machines/{id}/archive': { type: 'application/gzip', body: await archiveOf(machine.id) },
        'PUT /api/v1/deployments/{name}/archive': { type: 'application/gzip', body: await archiveOf(machine.id) },
        'PUT /api/v1/uploads/{token}': { type: 'application/gzip', body: await archiveOf(machine.id) },
      },
      onAnswer: (operation, status, body) => ((answers[operation] ??= {})[status] ??= body),
    })
    if (process.env.SHOW) console.log(failures.join('\n'))
    expect(failures).toEqual([])
    void snapshot
    void doomed
    if (!process.env.UPDATE_EXAMPLES) return
    // The statuses one pass doesn't reach, each made happen the way a caller meets it
    const keep = async (operation: string, status: number, method: string, path: string, body?: unknown) => {
      const response = await app.request(path, {
        method,
        headers: { ...headers, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      expect(response.status, `${operation}: ${await response.clone().text()}`).toBe(status)
      ;(answers[operation] ??= {})[status] = await response.json()
    }
    // A deploy from git starts building at once (202); the documented one waits for its upload (201)
    await keep('POST /api/v1/deployments', 202, 'POST', '/api/v1/deployments', {
      name: 'examples-from-git',
      git: { url: 'https://github.com/honojs/starter.git' },
    })
    const made = (await doc()).paths['/api/v1/machines'].post.requestBody.content['application/json'].example
    await keep('POST /api/v1/machines', 200, 'POST', '/api/v1/machines', made)
    await keep('POST /api/v1/machines/{id}/commands', 202, 'POST', `/api/v1/machines/${machine.id}/commands`, {
      cmd: 'sleep 30 && echo done',
      wait: 0,
    })
    await keep('POST /api/v1/machines/{id}/scripts', 202, 'POST', `/api/v1/machines/${machine.id}/scripts`, {
      script: 'sleep 30\necho done',
      wait: 0,
    })
    await call('POST', `/api/v1/machines/${machine.id}/ports/8000/share`)
    await keep(
      'POST /api/v1/machines/{id}/ports/{port}/share',
      200,
      'POST',
      `/api/v1/machines/${machine.id}/ports/8000/share`,
    )
    // An install answers 201 with the command it ran once it ends: the 202's command, followed to its end
    const installing = answers['POST /api/v1/machines/{id}/apps/{app}']?.[202] as { id: string } | undefined
    if (installing) {
      let installed: { status: string } = { status: 'running' }
      while (installed.status === 'running') installed = await call('GET', `/api/v1/commands/${installing.id}?wait=25`)
      ;(answers['POST /api/v1/machines/{id}/apps/{app}'] ??= {})[201] = installed
    }
    // A key and a webhook's secret are shown once: the example shows the shape, never a value anyone made
    const shownOnce = answers['POST /api/keys']?.[201] as { key?: string } | undefined
    if (shownOnce?.key) shownOnce.key = 'mk_example'.padEnd(shownOnce.key.length, '0')
    for (const operation of [
      'POST /api/v1/artifacts/{name}/people',
      'POST /api/v1/artifacts/{name}/people/{person}/links',
    ]) {
      const shown = answers[operation]?.[201] as { link?: string } | undefined
      if (shown?.link) shown.link = shown.link.replace(/[a-z0-9]{40}$/, 'example'.padEnd(40, '0'))
    }
    const seen = answers['POST /api/v1/artifacts/{name}/look']?.[200] as
      | { pictures: Record<string, string> }
      | undefined
    if (seen)
      for (const screen of Object.keys(seen.pictures))
        seen.pictures[screen] = seen.pictures[screen]!.replace(/[a-z0-9]{32}/, 'example'.padEnd(32, '0'))
    const sent = answers['POST /api/v1/artifact-uploads']?.[201] as { url: string; send: string } | undefined
    if (sent) {
      const token = sent.url.split('/').at(-1)!
      Object.assign(sent, {
        url: sent.url.replace(token, 'example'.padEnd(40, '0')),
        send: sent.send.replaceAll(token, 'example'.padEnd(40, '0')),
      })
    }
    const hook = answers['POST /api/v1/webhooks']?.[201] as { secret?: string } | undefined
    if (hook?.secret) hook.secret = 'whsec_example'.padEnd(hook.secret.length, '0')
    writeFileSync(
      fileURLToPath(new URL('../src/examples.gen.json', import.meta.url)),
      `${JSON.stringify(answers, null, 2)
        .replace(/http:\/\/([a-z0-9]{24})\.localhost/g, 'https://$1.machines.example.com')
        .replaceAll('http://localhost', 'https://machines.example.com')}\n`,
    )
  }, 300_000)
})
