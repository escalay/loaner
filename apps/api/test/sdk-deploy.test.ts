/**
 * The SDK's deploy: a folder packed the way a person expects (what git keeps, never .env files, long paths and the
 * executable bit intact), uploaded, and followed until it is ready or failed.
 */
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DeploymentFailed, loanerClient } from 'loaner-sdk'
import { filesOf, packFolder } from 'loaner-sdk/pack'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { testDb } from '../src/kit/index.js'

const LONG = `src/${'deeply-nested-folder/'.repeat(6)}component.tsx`

/** A folder with these files (a trailing `@` and a target makes a symlink). */
const folderWith = (files: Record<string, string>) => {
  const folder = mkdtempSync(join(tmpdir(), 'pack-'))
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true })
    writeFileSync(join(folder, name), content)
  }
  return folder
}

/** What the system's tar makes of an archive: its files, sorted. */
const unpack = (archive: Uint8Array) => {
  const into = mkdtempSync(join(tmpdir(), 'unpacked-'))
  execFileSync('tar', ['-xzf', '-', '-C', into], { input: archive })
  return {
    into,
    files: execFileSync('find', ['.', '-type', 'f', '-o', '-type', 'l'], { cwd: into, encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .map((path) => path.slice(2))
      .sort(),
  }
}

const git = (folder: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    cwd: folder,
    env: { PATH: process.env.PATH },
    stdio: 'pipe',
  })

describe('packing a folder', () => {
  it('keeps everything but node_modules, .git and .env files, with long paths, modes and links', async () => {
    const folder = folderWith({
      'package.json': '{"name":"site"}',
      'bin/run.sh': 'echo run\n',
      [LONG]: 'export const x = 1\n',
      'node_modules/hono/index.js': 'x',
      'packages/a/node_modules/b/index.js': 'x',
      '.env': 'KEY=secret',
      '.env.local': 'KEY=secret',
      '.well-known/security.txt': 'Contact: a@b.c',
    })
    chmodSync(join(folder, 'bin/run.sh'), 0o755)
    symlinkSync('package.json', join(folder, 'link.json'))
    const { into, files } = unpack(await packFolder(folder))
    expect(files).toEqual(['.well-known/security.txt', 'bin/run.sh', 'link.json', 'package.json', LONG].sort())
    expect(readFileSync(join(into, LONG), 'utf8')).toBe('export const x = 1\n')
    expect(lstatSync(join(into, 'bin/run.sh')).mode & 0o777).toBe(0o755)
    expect(readlinkSync(join(into, 'link.json'))).toBe('package.json')
  })

  it('inside a git repository keeps what git keeps: tracked and new files, not ignored or deleted ones', async () => {
    const folder = folderWith({
      '.gitignore': 'dist/\n',
      'index.js': 'tracked',
      'gone.js': 'tracked, then deleted',
      'dist/out.js': 'ignored',
      '.env': 'KEY=secret',
    })
    git(folder, 'init', '-q')
    git(folder, 'add', '-A')
    git(folder, 'commit', '-qm', 'first')
    rmSync(join(folder, 'gone.js'))
    writeFileSync(join(folder, 'new.js'), 'untracked')
    expect(await filesOf(folder)).toEqual(['.gitignore', 'gone.js', 'index.js', 'new.js'])
    expect(unpack(await packFolder(folder)).files).toEqual(['.gitignore', 'index.js', 'new.js'])
  })
})

describe('deploying with the SDK', () => {
  it('uploads a folder and follows it to its end, throwing the step and error of a failure', async () => {
    const app = await createApp({ db: await testDb(), env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'sdk-deploy-')) } })
    const { deployments } = loanerClient({ url: 'http://localhost', fetch: (request) => app.fetch(request) })
    const folder = folderWith({ 'index.html': '<title>Hi</title>' })
    // This server has no node template, so the deploy fails at its first step
    const failed = await deployments
      .deploy(folder, { name: 'sdk-site', env: { GREETING: 'hi' } })
      .catch((caught: unknown) => caught)
    expect(failed).toBeInstanceOf(DeploymentFailed)
    expect((failed as DeploymentFailed).card).toMatchObject({
      name: 'sdk-site',
      status: 'failed',
      step: 'machine',
      env: ['GREETING'],
    })
    expect((await deployments.list()).map((card) => card.name)).toEqual(['sdk-site'])
    expect((await deployments.logs('sdk-site', { of: 'build' })).app).toBeNull()
    await deployments.delete('sdk-site')
    expect(await deployments.list()).toEqual([])
  })
})
