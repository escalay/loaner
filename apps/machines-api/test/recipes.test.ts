/**
 * Every install recipe on container machines, Debian and Alpine: each one installs and its program runs, and the two
 * a container can't hold are refused with the reason. Opt-in (RECIPES=1): it downloads a few GB and takes minutes.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { dockerDriver } from '../src/drivers/docker/driver.js'
import { stopAllMachines } from '../src/features/machines/pool.js'
import { testDb } from '../src/kit/index.js'

type Json = Record<string, any>
let call: (path: string, init?: { method?: string; body?: unknown }) => Promise<{ status: number; body: Json }>

/** What shows each recipe's program runs, per distro where they differ. */
const CHECKS: Record<string, string | { debian: string; alpine: string }> = {
  git: 'git --version',
  go: 'go version',
  rust: 'rustc --version',
  nvim: 'nvim --version | head -1',
  tmux: 'tmux -V',
  node: 'node --version && npm --version',
  python: 'python3 --version',
  bun: 'bun --version',
  postgres: { debian: 'ls /usr/lib/postgresql/*/bin/postgres', alpine: 'postgres --version' },
  sqlite: 'sqlite3 --version',
  valkey: 'valkey-server --version',
  nginx: 'nginx -v 2>&1',
  htop: 'htop --version',
  mc: 'mc --version | head -1',
  claude: 'claude --version',
  fx: 'fx --version',
  dos: { debian: 'qemu-system-x86_64 --version | head -1', alpine: 'qemu-system-i386 --version | head -1' },
}
const REFUSED = ['docker', 'sshfs']

/** A command's card once it has ended, following it while it runs. */
const ended = async (card: Json) => {
  let current = card
  while (current.status === 'running') current = (await call(`/api/v1/commands/${current.id}?wait=25`)).body
  return current
}

describe.skipIf(!process.env.RECIPES).each(['debian', 'alpine'])('recipes on a %s container', (distro) => {
  let machine: string
  beforeAll(async () => {
    const app = await createApp({
      db: await testDb(),
      env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'recipes-')), MACHINE_MEMORY_MIB: '2048' },
      drivers: [dockerDriver({ namespace: `machines-api-recipes-${distro}` })],
    })
    call = async (path, init = {}) => {
      const res = await app.request(path, {
        method: init.method ?? 'GET',
        headers: { 'content-type': 'application/json' },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      })
      return { status: res.status, body: (await res.json()) as Json }
    }
    machine = (await call('/api/v1/machines', { method: 'POST', body: { distro, cpus: 2, diskMiB: 20480 } })).body.id
  }, 300_000)
  afterAll(() => stopAllMachines('the test ended'), 60_000)

  it.each(REFUSED)('refuses %s, saying why', async (app) => {
    const { status, body } = await call(`/api/v1/machines/${machine}/apps/${app}`, { method: 'POST', body: {} })
    expect([status, body.detail]).toEqual([409, expect.stringContaining('container machine')])
  })

  it.each(Object.keys(CHECKS))(
    'installs %s, and its program runs',
    async (app) => {
      const { body: listed } = await call(`/api/v1/apps/${app}`)
      if (listed.packages[distro] === null) return // the recipe itself doesn't run on this distro
      const installed = await ended(
        (await call(`/api/v1/machines/${machine}/apps/${app}`, { method: 'POST', body: {} })).body,
      )
      expect([installed.exitCode, installed.output.tail.slice(-600)]).toEqual([0, expect.stringContaining('ready:')])
      const check = CHECKS[app]!
      const ran = await ended(
        (
          await call(`/api/v1/machines/${machine}/commands`, {
            method: 'POST',
            body: { cmd: typeof check === 'string' ? check : check[distro as 'debian' | 'alpine'], wait: 25 },
          })
        ).body,
      )
      expect([ran.exitCode, ran.output.tail]).toEqual([0, expect.stringMatching(/\S/)])
    },
    1_200_000,
  )
})
