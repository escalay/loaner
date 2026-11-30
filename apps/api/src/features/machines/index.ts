/** Machines: make, list, inspect and delete Linux machines. The pool itself is made in app.ts and shared as a part. */
import { HAL_JSON, migrate } from '../../kit/index.js'
import type { Feature } from '../index.js'
import { templatesRepo } from '../templates/repo.js'
import { machinesHandlers, type RunOn } from './handlers.js'
import { machinesRepo } from './repo.js'
import { PATH, routes, TAG } from './routes.js'
import { MACHINES_MIGRATIONS } from './schema.js'
import { machinesTools } from './tools.js'

export const feature: Feature = {
  name: 'machines',
  tag: { name: TAG, description: 'Linux machines: make one in about a second, use it, delete it.' },
  migrations: MACHINES_MIGRATIONS,
  register: async (app, { db, parts }) => {
    await migrate(db, 'machines', MACHINES_MIGRATIONS)
    await parts.machines.recover()
    const runOn: RunOn = async (c, machineId, body) => {
      const authorization = c.req.header('authorization')
      const res = await app.request(`${PATH}/${encodeURIComponent(machineId)}/commands`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: HAL_JSON, ...(authorization ? { authorization } : {}) },
        body: JSON.stringify(body),
      })
      return (await res.json()) as Record<string, unknown>
    }
    const handle = machinesHandlers(
      machinesRepo(db),
      parts.machines,
      (id) => parts.snapshots.source(id),
      parts.access,
      runOn,
      (name) => templatesRepo(db).get(name),
    )
    app.openapi(routes.runtimes, handle.runtimes)
    app.openapi(routes.list, handle.list)
    app.openapi(routes.get, handle.get)
    app.openapi(routes.create, handle.create)
    app.openapi(routes.update, handle.update)
    app.openapi(routes.fork, handle.fork)
    app.openapi(routes.remove, handle.remove)
  },
  tools: machinesTools,
  samples: async (request) => {
    const { id } = (await (
      await request('/api/v1/machines', {
        method: 'POST',
        body: JSON.stringify({ name: 'machines sample', memoryMiB: 256 }),
      })
    ).json()) as { id: string }
    const { id: doomed } = (await (
      await request('/api/v1/machines', { method: 'POST', body: JSON.stringify({ name: 'to delete', memoryMiB: 256 }) })
    ).json()) as { id: string }
    return {
      create_machine: { name: 'made by the tool test', memoryMiB: 256 },
      list_runtimes: {},
      list_machines: {},
      get_machine: { machine: id },
      update_machine: { machine: id, labels: { sample: 'yes' } },
      extend_machine: { machine: id, ttlMinutes: 30 },
      fork_machine: { machine: id, count: 1, name: 'sample-fork' },
      delete_machine: { machine: doomed },
    }
  },
}
