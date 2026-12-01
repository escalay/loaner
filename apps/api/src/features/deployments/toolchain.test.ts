/** The Node and pnpm a deployment gets: which file wins, and the script that fetches a Node release when it must. */
import { execFile, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TOOLS_MJS, toolchainEnv, toolchainOf } from './toolchain.js'

describe('the Node an app asks for', () => {
  it.each([
    [{ '.node-version': 'v20.11.1\n' }, { spec: '20.11.1', from: '.node-version' }],
    [{ '.nvmrc': '# ours\nlts/iron\n' }, { spec: 'lts/iron', from: '.nvmrc' }],
    [{ '.tool-versions': 'python 3.12.1\nnodejs 22.3.0\n' }, { spec: '22.3.0', from: '.tool-versions' }],
    [
      { '.nvmrc': '18', '.node-version': '20' },
      { spec: '20', from: '.node-version' },
    ],
    [{ '.nvmrc': 'node\n' }, null],
    [{}, null],
  ])('reads %j as %j', (files, node) => expect(toolchainOf(null, files).node).toEqual(node))

  it('takes package.json’s pins after the files, and engines.node last', () => {
    expect(toolchainOf({ engines: { node: '>=18' }, volta: { node: '20.1.0' } }, {}).node).toEqual({
      spec: '20.1.0',
      from: 'package.json volta.node',
    })
    expect(
      toolchainOf({ engines: { node: '>=18' }, devEngines: { runtime: { name: 'node', version: '^22' } } }, {}).node,
    ).toEqual({ spec: '^22', from: 'package.json devEngines.runtime' })
    expect(toolchainOf({ engines: { node: '^20 || ^22' } }, {}).node).toEqual({
      spec: '^20 || ^22',
      from: 'package.json engines.node',
    })
    expect(toolchainOf({ engines: { node: '22' } }, { '.nvmrc': '20' }).node?.from).toBe('.nvmrc')
  })
})

describe('the pnpm a lockfile needs', () => {
  const lock = (version: string) => ({ 'pnpm-lock.yaml': `lockfileVersion: '${version}'\n\nsettings:\n` })
  it.each([
    ['9.0', null],
    ['6.0', 'pnpm@8'],
    ['6.1', 'pnpm@8'],
    ['5.4', 'pnpm@7'],
    ['5.3', 'pnpm@6'],
  ])('lockfileVersion %s: %s', (version, pnpm) => expect(toolchainOf(null, lock(version)).pnpm).toBe(pnpm))

  it('leaves it to packageManager when the app pins pnpm, and to nothing without a pnpm lockfile', () => {
    expect(toolchainOf({ packageManager: 'pnpm@8.15.9+sha512.abc' }, lock('6.0')).pnpm).toBeNull()
    expect(toolchainOf({ packageManager: 'npm@10.0.0' }, lock('6.0')).pnpm).toBe('pnpm@8')
    expect(toolchainOf(null, {}).pnpm).toBeNull()
  })

  it('hands the asks to the machine in its environment', () => {
    expect(toolchainEnv(toolchainOf(null, { '.nvmrc': '20', ...lock('6.0') }))).toEqual({
      LOANER_NODE: '20',
      LOANER_NODE_FROM: '.nvmrc',
      LOANER_PNPM: 'pnpm@8',
    })
    expect(toolchainEnv(toolchainOf(null, {}))).toEqual({})
  })
})

describe('the script that sets the Node up', () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-'))
  const platform = `linux-${process.arch}`
  const server: { it?: Server; url?: string } = {}
  /** A stand-in for nodejs.org/dist: v20.0.0 (whose node only says its version) and the running Node's own version. */
  beforeAll(async () => {
    const dist = join(root, 'dist')
    const folder = join(root, 'build', `node-v20.0.0-${platform}`, 'bin')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'node'), '#!/bin/sh\necho v20.0.0\n')
    chmodSync(join(folder, 'node'), 0o755)
    mkdirSync(join(dist, 'v20.0.0'), { recursive: true })
    const file = `node-v20.0.0-${platform}.tar.gz`
    spawnSync('tar', ['-czf', join(dist, 'v20.0.0', file), '-C', join(root, 'build'), `node-v20.0.0-${platform}`])
    const sum = createHash('sha256')
      .update(readFileSync(join(dist, 'v20.0.0', file)))
      .digest('hex')
    writeFileSync(join(dist, 'v20.0.0', 'SHASUMS256.txt'), `${sum}  ${file}\n${'0'.repeat(64)}  other.tar.gz\n`)
    writeFileSync(
      join(dist, 'index.json'),
      JSON.stringify([
        { version: process.version, files: [platform], lts: false },
        { version: 'v20.0.0', files: [platform], lts: 'Iron' },
        { version: 'v19.0.0', files: ['win-x64'], lts: false },
      ]),
    )
    // Only the files above, by their exact paths
    const served = new Map(
      ['/index.json', `/v20.0.0/${file}`, '/v20.0.0/SHASUMS256.txt'].map((path) => [
        path,
        readFileSync(join(dist, path)),
      ]),
    )
    server.it = createServer((req, res) => {
      const body = served.get(req.url ?? '')
      if (body) res.end(body)
      else res.writeHead(404).end()
    })
    await new Promise<void>((resolve) => server.it!.listen(0, '127.0.0.1', resolve))
    const address = server.it.address() as { port: number }
    server.url = `http://127.0.0.1:${address.port}`
    writeFileSync(join(root, 'tools.mjs'), TOOLS_MJS)
  })
  afterAll(() => server.it?.close())

  /** Runs the script as the install step does, into a fresh tools folder. */
  const setUp = async (env: Record<string, string>) => {
    const tools = mkdtempSync(join(root, 'tools-'))
    // Not spawnSync: the stand-in server answers from this same process
    return new Promise<{ status: number; out: string; tools: string }>((resolve) =>
      execFile(
        process.execPath,
        [join(root, 'tools.mjs')],
        { env: { ...process.env, LOANER_TOOLS: tools, LOANER_NODE_DIST: server.url!, ...env } },
        (error, stdout, stderr) =>
          resolve({ status: error ? Number(error.code ?? 1) : 0, out: `${stdout}${stderr}`, tools }),
      ),
    )
  }

  it('fetches the newest matching release, checked against its sums, and puts it first', async () => {
    const run = await setUp({ LOANER_NODE: '20', LOANER_NODE_FROM: '.nvmrc' })
    expect(run.out).toContain('Installing Node v20.0.0 (.nvmrc asks for 20')
    expect(run.out).toContain('Using Node v20.0.0')
    expect(run.status).toBe(0)
    expect(spawnSync(join(run.tools, 'bin', 'node'), { encoding: 'utf8' }).stdout).toBe('v20.0.0\n')
  })

  it('names a long-term release by its name', async () => {
    const run = await setUp({ LOANER_NODE: 'lts/iron', LOANER_NODE_FROM: '.nvmrc' })
    expect([run.status, run.out]).toEqual([0, expect.stringContaining('Installing Node v20.0.0')])
  })

  it('keeps the machine’s Node when it already fits', async () => {
    const run = await setUp({
      LOANER_NODE: `>=${process.versions.node}`,
      LOANER_NODE_FROM: 'package.json engines.node',
    })
    expect(run.status).toBe(0)
    expect(run.out).not.toContain('Installing Node')
    expect(run.out).toContain(`Using Node ${process.version}`)
  })

  it('fails, naming the file, when nothing matches, and never runs on a Node it wasn’t asked for', async () => {
    const none = await setUp({ LOANER_NODE: '19', LOANER_NODE_FROM: '.node-version' })
    expect([none.status, none.out]).toEqual([
      1,
      expect.stringContaining('.node-version asks for Node 19, and no Node release'),
    ])
    const nonsense = await setUp({ LOANER_NODE: 'hydrogen-ish', LOANER_NODE_FROM: '.nvmrc' })
    expect([nonsense.status, nonsense.out]).toEqual([1, expect.stringContaining("isn't a version or a range")])
  })
})
