/** What a deployment runs, read from an app's files: one case per framework, lockfile and loaner.json rule. */
import { describe, expect, it } from 'vitest'
import { planOf } from './detect.js'

const app = (packageJson: object | null, files: string[] = [], loanerJson: object | null = null) =>
  planOf({ packageJson: packageJson as never, files: packageJson ? ['package.json', ...files] : files, loanerJson })

describe('a deployment plan', () => {
  it('starts Next.js on every address, built by the lockfile’s manager', () => {
    expect(app({ scripts: { build: 'next build' }, dependencies: { next: '16' } }, ['pnpm-lock.yaml'])).toEqual({
      framework: 'next',
      install: 'pnpm install --frozen-lockfile',
      build: 'pnpm run build',
      start: 'pnpm exec next start -H 0.0.0.0 -p $PORT',
      staticDir: null,
      port: 3000,
    })
  })

  it('serves a Vite app’s dist as files, so no dev server refuses the shared host', () => {
    expect(
      app({ scripts: { build: 'vite build' }, devDependencies: { vite: '7' } }, ['package-lock.json']),
    ).toMatchObject({
      framework: 'vite',
      install: 'npm ci',
      build: 'npm run build',
      start: null,
      staticDir: 'dist',
    })
  })

  it('starts Astro’s server build, or serves its static build', () => {
    expect(app({ dependencies: { astro: '6' } }, ['bun.lock'])).toMatchObject({
      framework: 'astro',
      install: 'bun install --frozen-lockfile',
      build: 'bunx astro build',
      start: expect.stringContaining('dist/server/entry.mjs'),
    })
  })

  it('runs any app with a start script (Hono, Express, plain Node)', () => {
    expect(app({ scripts: { start: 'node server.js' }, dependencies: { hono: '4' } })).toMatchObject({
      framework: 'node',
      install: 'npm install',
      build: null,
      start: 'npm run start',
    })
  })

  it('serves a folder with only an index.html as it is', () => {
    expect(app(null, ['index.html', 'style.css'])).toMatchObject({ framework: 'static', staticDir: '.', install: null })
  })

  it('follows loaner.json over what it would guess', () => {
    expect(
      app({ scripts: { start: 'node a.js' }, dependencies: { next: '16' } }, [], { start: 'node b.js', port: 8080 }),
    ).toMatchObject({ framework: 'loaner.json', start: 'node b.js', port: 8080, install: 'npm install' })
  })

  it('says what to add when there is nothing to start', () => {
    expect(app({ scripts: { test: 'vitest' } })).toEqual({ problem: expect.stringContaining('"start" script') })
    expect(app(null, ['README.md'])).toEqual({ problem: expect.stringContaining('loaner.json') })
    expect(app(null, [], {})).toEqual({ problem: expect.stringContaining('`start`') })
  })
})
