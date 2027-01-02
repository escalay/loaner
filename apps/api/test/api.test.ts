import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import type { Driver } from '../src/drivers/index.js'
import { unkernelDriver } from '../src/drivers/unkernel/driver.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import BRAND from '../brand/brand.js'
import { createApp, TOOLS, VERSION } from '../src/app.js'
import { BRAND_ASSETS } from '../src/brand.gen.js'
import { FEATURES } from '../src/features/index.js'
import { stopAllMachines } from '../src/features/machines/pool.js'
import { guideFiles, guideModuleSource, hashApiKey, testDb } from '../src/kit/index.js'
import { guideSkillProblems } from '../src/kit/mcp/index.js'
import { cliGaps, guideGaps, guideRoutes, lintOpenApi, toolRoutes, toolsRun } from '../src/kit/testing/index.js'

const GUIDE_DIR = fileURLToPath(new URL('../guide', import.meta.url))
const KEY = 'test-key'
const headers = { authorization: `Bearer ${KEY}` }
// One app for these checks: each reads the whole app (its document, tools, guide) and none counts rows. A test that
// counts what it made gets an app of its own, as a feature's test does
/**
 * A container runtime that builds templates and boots nothing, so the template tools have one to answer from here.
 * Real builds run in the docker tests.
 */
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
const STATE_DIR = mkdtempSync(join(tmpdir(), 'loaner-'))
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
    // Each feature's samples boot machines of their own: more than the default 8 at once
    MAX_MACHINES: '20',
    // Keys asked of every caller, as a deployment would: the key tools (who_am_i, create_key…) need it
    AUTH: 'keys',
  },
})
// The samples boot real machines (kernels in worker threads): power them off, or the run never ends
afterAll(() => stopAllMachines('the test ended'), 60_000)
const request = async (path: string, init: RequestInit = {}) =>
  app.request(path, {
    ...init,
    headers: { ...headers, 'content-type': 'application/json', ...(init.headers as Record<string, string>) },
  })
const doc = async () => (await app.request('/openapi.json', { headers })).json()

describe('the API', () => {
  it('documents every route to the standard, and every tool lands on one', async () => {
    expect(lintOpenApi(await doc())).toEqual([])
    expect(toolRoutes(TOOLS, await doc())).toEqual([])
  })

  it('runs every MCP tool against its route', async () => {
    const made = async (name: string) =>
      (
        (await (await request('/api/keys', { method: 'POST', body: JSON.stringify({ name }) })).json()) as {
          id: string
        }
      ).id
    const keySamples = {
      who_am_i: {},
      list_keys: {},
      get_key: { id: await made('sample-key') },
      create_key: { name: 'tool-key' },
      delete_key: { id: await made('doomed-key') },
      get_telemetry: {},
    }
    const samples = Object.assign(
      keySamples,
      ...(await Promise.all(FEATURES.map((feature) => feature.samples(request)))),
    )
    updaterRuns()
    expect(await toolsRun(TOOLS, app, samples, { headers })).toEqual([])
  }, 180_000)

  it('names every tool’s command for the command line, with an example', () => {
    expect(cliGaps({ tools: TOOLS })).toEqual([])
  })

  it('tells an agent without MCP how to call each artifact, data and URL tool, over HTTP and as a command', async () => {
    const rows = guideFiles(GUIDE_DIR)
      .get('skills/loaner-artifacts/references/without-mcp.md')!
      .split('\n')
      .filter((line) => line.startsWith('| '))
    const { paths } = (await doc()) as { paths: Record<string, Record<string, { tags?: string[] }>> }
    const names = new Set(
      FEATURES.filter((feature) => ['artifacts', 'data', 'urls'].includes(feature.name)).flatMap((feature) =>
        feature.tools.map((tool) => tool.name),
      ),
    )
    const gaps = TOOLS.filter((tool) => names.has(tool.name)).flatMap((tool) => {
      const mine = rows
        .filter((row) => new RegExp(`\\b${tool.name}\\b`).test(row) && row.includes('/api/v1/'))
        .join('\n')
      // publish_artifact is \`loaner publish\` for a folder
      const spec = typeof tool.cli === 'string' ? tool.cli : tool.cli?.name
      const command = tool.name === 'publish_artifact' ? 'loaner publish' : `loaner ${spec}`
      return mine.includes(command) ? [] : [`${tool.name}: no row with its call and \`${command}\``]
    })
    expect(gaps).toEqual([])
    const told = rows.join('\n')
    const untold = Object.entries(paths)
      .filter(([, methods]) =>
        Object.values(methods).some((one) => one.tags?.some((tag) => ['Artifacts', 'Data', 'URLs'].includes(tag))),
      )
      .map(([path]) => path)
      // Addresses an answer hands over whole
      .filter((path) => !/artifact-looks|artifact-uploads\/\{token\}/.test(path) && !told.includes(path))
    expect(untold).toEqual([])
  })

  it('fills every placeholder in the agent guide', async () => {
    expect(guideGaps(guideFiles(GUIDE_DIR), {}, { doc: await doc(), tools: TOOLS, brand: BRAND })).toEqual([])
  })

  it('names only routes the API has in the agent guide', async () => {
    expect(guideRoutes(guideFiles(GUIDE_DIR), await doc())).toEqual([])
  })

  it('names itself with brand/ on MCP and the Server Card, and serves its icon', async () => {
    expect((await app.request('/icon.svg')).status).toBe(200)
    const card = await (await app.request('/mcp/server-card')).json()
    expect(card).toMatchObject({ title: BRAND.title, description: BRAND.description })
    // The SVG last; once `npx @escalay/kit brand` has rendered the PNGs, the inline one Claude shows comes first
    expect(card.icons.at(-1)).toMatchObject({ mimeType: 'image/svg+xml' })
    expect(card.icons[0].src.startsWith('data:image/png;base64,')).toBe('png' in BRAND_ASSETS)
  })

  it('offers its skill to install, with every playbook, and links each from the skill', async () => {
    const files = guideFiles(GUIDE_DIR)
    const index = (await (await app.request('/.well-known/agent-skills/index.json')).json()) as {
      skills: { name: string }[]
    }
    const skills = [...files.keys()].flatMap((path) => path.match(/^skills\/([^/]+)\/SKILL\.md$/)?.[1] ?? [])
    expect(index.skills.map((skill) => skill.name).sort()).toEqual(skills.sort())
    for (const skill of skills) {
      const playbooks = [...files.keys()].filter((path) => path.startsWith(`skills/${skill}/references/`))
      // A product skill installs from the repository as it is: no placeholder, and no playbook the skill does not name
      for (const path of [`skills/${skill}/SKILL.md`, ...playbooks])
        expect(files.get(path), path).not.toMatch(/\{\{[^}]+\}\}/)
      for (const path of playbooks)
        expect(files.get(`skills/${skill}/SKILL.md`), path).toContain(path.slice(`skills/${skill}/`.length))
    }
  })

  it('loads every skill as its MCP server reads it (quote a description with a colon in it)', async () => {
    expect(await guideSkillProblems({ files: guideFiles(GUIDE_DIR) })).toEqual([])
  })

  it('serves the guide folder as it is now (run `pnpm guide` after editing guide/)', () => {
    expect(readFileSync(new URL('../src/guide.gen.ts', import.meta.url), 'utf8')).toBe(
      guideModuleSource(guideFiles(GUIDE_DIR)),
    )
  })
})
