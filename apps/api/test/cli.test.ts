/**
 * The `loaner` command (packages/sdk/cli): every tool named well and packaged as the server offers it, and its jobs
 * (deploy, logs, open) run against the whole app the way a person runs them.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { createCli } from '../../../packages/sdk/cli/engine/index.js'
import { envOf, nameOf } from '../../../packages/sdk/cli/jobs/deploy.js'
import { jobs } from '../../../packages/sdk/cli/jobs/index.js'
import { createApp, VERSION } from '../src/app.js'
import { testDb } from '../src/kit/index.js'
import { mountedMcp } from '../src/kit/mcp/index.js'
import { cliGaps, cliSnapshot } from '../src/kit/testing/index.js'

const ADMIN = 'admin-key-for-the-cli-test-0123'
const packaged = readFileSync(new URL('../../../packages/sdk/cli/commands.json', import.meta.url), 'utf8')
const app = await createApp({
  db: await testDb(),
  env: { AUTH: 'keys', ADMIN_KEY: ADMIN, STATE_DIR: mkdtempSync(join(tmpdir(), 'cli-')) },
})
const { tools, resources } = mountedMcp(app)

/** The `loaner` command in this process, against the whole app, signed in with a key. */
const loaner = async (argv: string[]) => {
  let out = ''
  let err = ''
  const cli = createCli({
    name: 'loaner',
    envPrefix: 'LOANER',
    version: VERSION,
    snapshot: JSON.parse(packaged),
    jobs,
    fetch: async (input, init) => app.request(String(input), init),
    io: {
      stdout: { write: (text: string) => (out += text) },
      stderr: { write: (text: string) => (err += text) },
      stdin: Readable.from(['']) as never,
      env: { LOANER_URL: 'http://localhost', LOANER_API_KEY: ADMIN },
      configDir: mkdtempSync(join(tmpdir(), 'cli-config-')),
    },
  })
  return { code: await cli.run(argv), out, err }
}

describe('the loaner command', () => {
  it('names every tool, resource and job well', () => {
    expect(cliGaps({ tools, resources, jobs })).toEqual([])
  })

  it('packages the commands as they are now (run `pnpm commands` after changing a tool or a job)', () => {
    expect(packaged).toBe(
      `${JSON.stringify(cliSnapshot({ app: 'loaner', version: VERSION, tools, resources, jobs }), null, 2)}\n`,
    )
  })

  it('offers the same commands from the server as it packages, and runs them', async () => {
    const listed = await loaner(['commands', '--json'])
    expect(listed.code, listed.err).toBe(0)
    expect(JSON.parse(listed.out)).toEqual(JSON.parse(packaged))
    expect((await loaner(['doctor'])).out).toMatch(/^ok {4}drift/m)
  })
})

describe('loaner deploy, logs and open', () => {
  it('names a deployment after its package, and reads a .env file', () => {
    const folder = mkdtempSync(join(tmpdir(), 'My Site-'))
    expect(nameOf(folder)).toMatch(/^my-site-/)
    writeFileSync(join(folder, 'package.json'), '{"name":"@acme/Docs_Site"}')
    expect(nameOf(folder)).toBe('acme-docs-site')
    expect(envOf('# keys\nexport API_URL="https://a.b"\nEMPTY=\nTOKEN=\'x=y\'\nnot a pair\n')).toEqual({
      API_URL: 'https://a.b',
      EMPTY: '',
      TOKEN: 'x=y',
    })
  })

  it('uploads a folder and says at which step it failed; logs and open speak of it', async () => {
    const folder = join(mkdtempSync(join(tmpdir(), 'cli-deploy-')), 'site')
    mkdirSync(folder)
    writeFileSync(join(folder, 'index.html'), '<title>Hi</title>')
    // This server has no node template, so the deploy fails at its first step
    const deployed = await loaner(['deploy', folder, '--env', 'GREETING=hi'])
    expect(deployed.code).not.toBe(0)
    expect(deployed.err).toContain('site failed at machine')
    expect(deployed.err).toContain('loaner logs site --of build')
    const card = await loaner(['deployment', 'view', 'site', '--json'])
    expect(JSON.parse(card.out)).toMatchObject({ name: 'site', kind: 'app', env: ['GREETING'] })
    expect((await loaner(['deployment', 'view', 'site'])).out).toContain(
      'site · app · failed at machine · env GREETING',
    )
    expect((await loaner(['logs', 'site'])).code).toBe(0)
    const opened = await loaner(['open', 'site'])
    expect([opened.code, opened.err]).toEqual([4, expect.stringContaining('has no URL yet')])
    expect((await loaner(['logs', 'nothing-here'])).code).toBe(3)
    expect((await loaner(['deployment', 'delete', 'site', '--yes'])).code).toBe(0)
  })

  it('hands an agent over MCP the upload link and the command that sends a folder there', async () => {
    const made = await loaner(['deployment', 'create', '--name', 'over-mcp', '--upload'])
    expect(made.code, made.err).toBe(0)
    expect(made.out).toContain('over-mcp · preview · waiting at upload')
    expect(made.out).toMatch(
      /npx -y loaner-sdk deploy <folder> --upload 'http:\/\/localhost\/api\/v1\/uploads\/[A-Za-z0-9]{32}'/,
    )
    await loaner(['deployment', 'delete', 'over-mcp', '--yes'])
  })

  it('sends a folder to an upload link signed out, and says where it failed', async () => {
    const made = await app.request('/api/v1/deployments', {
      method: 'POST',
      headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'linked', upload: true }),
    })
    const { upload } = (await made.json()) as { upload: { url: string } }
    const folder = join(mkdtempSync(join(tmpdir(), 'cli-link-')), 'site')
    mkdirSync(folder)
    writeFileSync(join(folder, 'index.html'), '<title>Hi</title>')
    // The link is reached with plain fetch, as on any computer: here, the app itself
    const real = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      app.request(String(input), init)) as typeof fetch
    try {
      // As servers before 0.8.1 handed it over: no scheme
      const sent = await loaner(['deploy', folder, '--upload', upload.url.replace('http://', '')])
      expect(sent.err).toContain('Uploading')
      expect(sent.err).toContain('linked failed at machine')
      expect((await loaner(['deploy', folder, '--upload', 'https://example.com/elsewhere'])).err).toContain(
        'is not an upload link',
      )
    } finally {
      globalThis.fetch = real
    }
    await loaner(['deployment', 'delete', 'linked', '--yes'])
  })
})
