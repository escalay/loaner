import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

it('keeps Git operations run by the pre-push checks inside their own repositories', () => {
  const parent = mkdtempSync(join(tmpdir(), 'parent-'))
  const fixture = mkdtempSync(join(tmpdir(), 'fixture-'))
  const env = { PATH: process.env.PATH }
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()

  for (const [folder, file] of [
    [parent, 'parent.txt'],
    [fixture, 'fixture.txt'],
  ] as const) {
    git(folder, 'init', '-q')
    writeFileSync(join(folder, file), 'example')
    git(folder, 'add', file)
  }

  const hook = fileURLToPath(new URL('../../../.githooks/pre-push', import.meta.url))
  const gitDir = join(parent, '.git')
  const head = git(parent, 'symbolic-ref', 'HEAD')
  const checked = execFileSync('sh', ['-c', 'pnpm() { git ls-files; }; . "$1"', 'sh', hook], {
    cwd: fixture,
    env: { ...env, GIT_DIR: gitDir, GIT_WORK_TREE: parent, GIT_INDEX_FILE: join(gitDir, 'index') },
    encoding: 'utf8',
  })
  expect(checked.trim().split('\n')).toEqual(['fixture.txt', 'fixture.txt', 'fixture.txt'])
  expect(git(parent, 'symbolic-ref', 'HEAD')).toBe(head)
  expect(git(parent, 'ls-files')).toBe('parent.txt')
})
