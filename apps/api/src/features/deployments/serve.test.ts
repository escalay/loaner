/** The static server a deployment's built folder is served by: files, a single-page app's routes, never dot files. */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SERVE_MJS } from './detect.js'

const root = mkdtempSync(join(tmpdir(), 'serve-'))
const port = 20_000 + Math.floor(Math.random() * 20_000)
const server = { kill: () => {} }

beforeAll(async () => {
  const site = join(root, 'site')
  for (const folder of ['.git', '.well-known', 'assets']) mkdirSync(join(site, folder), { recursive: true })
  writeFileSync(join(site, 'index.html'), '<title>Home</title>')
  writeFileSync(join(site, 'assets', 'app.js'), 'console.log(1)')
  writeFileSync(join(site, '.git', 'config'), 'url = https://x-access-token:secret@github.com/a/b')
  writeFileSync(join(site, '.env'), 'KEY=secret')
  writeFileSync(join(site, '.well-known', 'security.txt'), 'Contact: a@b.c')
  writeFileSync(join(root, 'serve.mjs'), SERVE_MJS)
  const child = spawn(process.execPath, [join(root, 'serve.mjs'), site], {
    env: { ...process.env, PORT: String(port) },
  })
  server.kill = () => child.kill()
  for (let tries = 0; tries < 200; tries++) {
    if (
      await fetch(`http://127.0.0.1:${port}/`).then(
        () => true,
        () => false,
      )
    )
      return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}, 30_000)
afterAll(() => server.kill())

const get = (path: string) => fetch(`http://127.0.0.1:${port}${path}`).then(async (r) => [r.status, await r.text()])

describe('the static server', () => {
  it('serves files, and a route of a single-page app as its index.html', async () => {
    expect(await get('/assets/app.js')).toEqual([200, 'console.log(1)'])
    expect(await get('/tasks/42')).toEqual([200, '<title>Home</title>'])
    expect((await get('/missing.png'))[0]).toBe(404)
  })

  it('never serves dot files, where a git token or an .env would be', async () => {
    expect((await get('/.git/config'))[0]).toBe(404)
    expect((await get('/.env'))[0]).toBe(404)
    expect((await get('/assets/../.env'))[0]).toBe(404)
    expect(await get('/.well-known/security.txt')).toEqual([200, 'Contact: a@b.c'])
  })
})

describe('the static server on a site with its own 404 page', () => {
  it('shows that page with a 404, and still serves the pages it has', async () => {
    const site = join(root, 'pages')
    mkdirSync(join(site, 'blog'), { recursive: true })
    writeFileSync(join(site, 'index.html'), '<title>Home</title>')
    writeFileSync(join(site, 'blog', 'index.html'), '<title>Blog</title>')
    writeFileSync(join(site, '404.html'), '<title>Lost</title>')
    const other = port + 1
    const child = spawn(process.execPath, [join(root, 'serve.mjs'), site], {
      env: { ...process.env, PORT: String(other) },
    })
    try {
      const at = (path: string) =>
        fetch(`http://127.0.0.1:${other}${path}`).then(async (r) => [r.status, await r.text()])
      // A busy CI runner can take seconds to start a Node process
      for (let tries = 0; tries < 200 && !(await at('/').catch(() => null)); tries++)
        await new Promise((resolve) => setTimeout(resolve, 100))
      expect(await at('/blog/')).toEqual([200, '<title>Blog</title>'])
      expect(await at('/nope')).toEqual([404, '<title>Lost</title>'])
      expect(await at('/missing.png')).toEqual([404, '<title>Lost</title>'])
    } finally {
      child.kill()
    }
  }, 30_000)
})
