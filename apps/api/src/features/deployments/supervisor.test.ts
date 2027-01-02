/** The supervisor keeps a deployment's app running: started again when it ends, given up on when it keeps crashing. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CommandsRepo } from '../commands/repo.js'
import type { Runner } from '../commands/runner.js'
import type { CommandRow } from '../commands/schema.js'
import type { MachinePool } from '../machines/pool.js'
import type { DeploymentsRepo } from './repo.js'
import type { DeploymentRow } from './schema.js'
import { superviseDeployments } from './supervisor.js'

const deployment = (change: Partial<DeploymentRow> = {}): DeploymentRow => ({
  name: 'focus',
  kind: 'app',
  owner: null,
  status: 'ready',
  step: null,
  error: null,
  framework: 'node',
  machineId: 'mch_1',
  slug: 'slug',
  port: 3000,
  source: { type: 'archive' },
  env: { GREETING: 'hi' },
  ttlMinutes: null,
  memoryMiB: null,
  uploadToken: null,
  uploadExpires: null,
  dataToken: null,
  startCmd: 'npm run start',
  commands: { start: 'cmd_0' },
  createdAt: '',
  updatedAt: '',
  ...change,
})

/** One deployment, one machine and the commands started on it, all in memory. */
const world = (row: DeploymentRow, { live = true } = {}) => {
  const rows = new Map([[row.name, row]])
  const records = new Map<string, Partial<CommandRow>>([
    [
      'cmd_0',
      { id: 'cmd_0', state: 'exited', exitCode: 1, startedAt: '2026-11-30T10:00:00Z', endedAt: '2026-11-30T12:00:00Z' },
    ],
  ])
  const running = new Set<string>()
  const started: { machineId: string; cmd: string; env?: Record<string, string> }[] = []
  const touched: string[] = []
  const guest = {
    exec: async () => ({ stdout: new Uint8Array(), stderr: new Uint8Array(), exitCode: 0 }),
  }
  const supervisor = superviseDeployments({
    repo: {
      list: async () => [...rows.values()],
      update: async (name: string, change: Partial<DeploymentRow>) =>
        void rows.set(name, { ...rows.get(name)!, ...change }),
    } as unknown as DeploymentsRepo,
    pool: {
      isLive: () => live,
      touch: async (id: string) => void touched.push(id),
      guestOf: async () => guest,
    } as unknown as MachinePool,
    commands: {
      live: (id: string) => running.has(id),
      start: async (machineId: string, input: { cmd: string; env?: Record<string, string> }) => {
        const id = `cmd_${started.length + 1}`
        started.push({ machineId, cmd: input.cmd, env: input.env })
        running.add(id)
        records.set(id, { id, state: 'running', startedAt: new Date().toISOString(), endedAt: null })
        return { id }
      },
    } as unknown as Runner,
    records: { get: async (id: string) => records.get(id) } as unknown as CommandsRepo,
  })
  supervisor.stop()
  /** The app it started last ends now, after running `seconds`. */
  const exits = (seconds: number) => {
    const id = `cmd_${started.length}`
    running.delete(id)
    const end = Date.now()
    records.set(id, {
      id,
      state: 'exited',
      exitCode: 1,
      startedAt: new Date(end - seconds * 1000).toISOString(),
      endedAt: new Date(end).toISOString(),
    })
  }
  return { tick: supervisor.tick, row: () => rows.get(row.name)!, started, touched, exits }
}

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-30T12:00:05Z') }))
afterEach(() => vi.useRealTimers())
const later = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000)

describe('the deployment supervisor', () => {
  it('starts an app that ended again, with its environment, and its logs follow the new process', async () => {
    const app = world(deployment())
    await app.tick()
    expect(app.started).toEqual([
      {
        machineId: 'mch_1',
        cmd: expect.stringContaining('npm run start'),
        env: expect.objectContaining({ GREETING: 'hi', PORT: '3000' }),
      },
    ])
    expect(app.row().commands.start).toBe('cmd_1')
    await app.tick()
    expect(app.started).toHaveLength(1)
  })

  it('keeps an app’s machine in use, and lets a preview’s idle out', async () => {
    const app = world(deployment({ commands: {} }))
    await app.tick()
    expect(app.touched).toEqual(['mch_1'])
    const preview = world(deployment({ kind: 'preview', ttlMinutes: 120 }))
    await preview.tick()
    expect(preview.touched).toEqual([])
  })

  it('gives up after five quick exits in a row, with a pause that grows between them', async () => {
    const app = world(deployment())
    await app.tick()
    for (let exit = 1; exit < 5; exit++) {
      app.exits(2)
      await app.tick()
      expect(app.started).toHaveLength(exit)
      later(2 ** exit)
      await app.tick()
      expect(app.started).toHaveLength(exit + 1)
    }
    app.exits(2)
    later(60)
    await app.tick()
    expect(app.row()).toMatchObject({ status: 'failed', step: 'start', startCmd: null })
    expect(app.row().error).toContain('5 times in a row')
    later(60)
    await app.tick()
    expect(app.started).toHaveLength(5)
  })

  it('counts an app that ran a while before it ended as a fresh start', async () => {
    const app = world(deployment())
    await app.tick()
    for (let exit = 0; exit < 8; exit++) {
      app.exits(600)
      later(2)
      await app.tick()
    }
    expect(app.started).toHaveLength(9)
    expect(app.row().status).toBe('ready')
  })

  it('leaves it alone while a new version starts, once it was deleted, or when its machine is gone', async () => {
    const starting = world(deployment({ status: 'building', step: 'start' }))
    await starting.tick()
    expect(starting.started).toEqual([])
    const crashed = world(deployment({ status: 'failed', startCmd: null }))
    await crashed.tick()
    expect(crashed.started).toEqual([])
    const gone = world(deployment(), { live: false })
    await gone.tick()
    expect(gone.started).toEqual([])
  })

  it('keeps the serving version running while a new one builds, or after one failed', async () => {
    const building = world(deployment({ status: 'building', step: 'install' }))
    await building.tick()
    expect(building.started).toHaveLength(1)
    const failed = world(deployment({ status: 'failed', step: 'build' }))
    await failed.tick()
    expect(failed.started).toHaveLength(1)
  })
})
