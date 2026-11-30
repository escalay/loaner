/**
 * Keeps each deployment's serving app running, also while a new version builds or after one failed: when its start
 * command ends (it exited, crashed, or a Loaner restart lost it), it is started again on the same machine, after a
 * pause that grows with each quick exit; five quick exits in a row mark the deployment failed. An `app` keeps its machine from stopping idle; a `preview` doesn't.
 */
import type { CommandsRepo } from '../commands/repo.js'
import type { Runner } from '../commands/runner.js'
import type { MachinePool } from '../machines/pool.js'
import { launch } from './pipeline.js'
import type { DeploymentsRepo } from './repo.js'
import type { DeploymentRow } from './schema.js'

const EVERY_MS = 5_000
/** An app that ends sooner than this after its start counts as a quick exit. */
const QUICK_EXIT_MS = 30_000
const MAX_QUICK_EXITS = 5
/** How often an app's machine is marked as used, well inside the shortest idle time. */
const KEEP_ALIVE_MS = 60_000

export interface SupervisorContext {
  repo: DeploymentsRepo
  pool: MachinePool
  commands: Runner
  records: CommandsRepo
}

export const superviseDeployments = ({ repo, pool, commands, records }: SupervisorContext) => {
  const restarts = new Map<string, { quick: number; nextAt: number }>()
  const touched = new Map<string, number>()
  let busy = false

  const tick = async () => {
    if (busy) return
    busy = true
    try {
      // A row or machine that changed under it is looked at again on the next tick
      for (const row of await repo.list()) await keep(row).catch(() => undefined)
    } finally {
      busy = false
    }
  }

  /** One deployment: kept in use if it is an app, and started again if its app ended. */
  const keep = async (row: DeploymentRow) => {
    const { name, machineId, startCmd, port } = row
    if (!machineId || !startCmd || !port || !pool.isLive(machineId)) return
    // A new version is starting: its start command is the one on the row until it is ready or fails
    if (row.status === 'building' && (row.step === 'start' || row.step === 'share')) return
    const now = Date.now()
    if (row.kind === 'app' && now - (touched.get(machineId) ?? 0) > KEEP_ALIVE_MS) {
      touched.set(machineId, now)
      await pool.touch(machineId)
    }
    const start = row.commands.start
    if (start && commands.live(start)) return
    const record = start ? await records.get(start) : undefined
    // Its machine is going: nothing to start it on
    if (record?.endReason?.startsWith('its machine ended')) return
    const state = restarts.get(name) ?? { quick: 0, nextAt: 0 }
    if (now < state.nextAt) return
    const ranFor = record?.endedAt ? Date.parse(record.endedAt) - Date.parse(record.startedAt) : Infinity
    const quick = ranFor < QUICK_EXIT_MS ? state.quick + 1 : 0
    if (quick >= MAX_QUICK_EXITS) {
      restarts.delete(name)
      await repo.update(name, {
        status: 'failed',
        step: 'start',
        // Not started again until it is deployed again
        startCmd: null,
        error: `It exited ${quick} times in a row within ${QUICK_EXIT_MS / 1000} s of starting (last: ${record?.state}${record?.exitCode != null ? ` ${record.exitCode}` : ''}). deployment_logs with of "app" shows why; deploy it again once fixed.`,
      })
      return
    }
    try {
      const guest = await pool.guestOf(machineId)
      const started = await launch(commands, guest, machineId, { startCmd, port, env: row.env })
      await repo.update(name, { commands: { ...row.commands, start: started.id } })
    } finally {
      restarts.set(name, { quick, nextAt: now + 1_000 * 2 ** quick })
    }
  }

  const timer = setInterval(() => void tick(), EVERY_MS)
  timer.unref()
  return { tick, stop: () => clearInterval(timer) }
}
