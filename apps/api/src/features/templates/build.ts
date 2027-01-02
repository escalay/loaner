/** Builds a template in the background: ready with its distro, or failed with the build's own last lines. */
import type { Runtime } from '../../drivers/index.js'
import type { MachinePool } from '../machines/pool.js'
import type { TemplatesRepo } from './repo.js'
import type { TemplateRow } from './schema.js'

export const templateBuilder =
  ({ repo, machines }: { repo: TemplatesRepo; machines: MachinePool }) =>
  async (row: TemplateRow) => {
    try {
      const { distro } = await machines.buildTemplate(
        {
          ...(row.image ? { image: row.image } : {}),
          ...(row.dockerfile ? { dockerfile: row.dockerfile } : {}),
          ...(row.memoryMiB ? { memoryMiB: row.memoryMiB } : {}),
        },
        (row.runtime ?? 'container') as Runtime,
      )
      await repo.update(row.name, { status: 'ready', distro, readyAt: new Date().toISOString() })
    } catch (error) {
      await repo.update(row.name, { status: 'failed', error: (error as Error).message.slice(-4_000) })
    }
    machines.templateChanged(row.name)
  }
