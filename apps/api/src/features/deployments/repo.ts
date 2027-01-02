/** Deployments in the database: the only place they are queried. */
import { desc, eq } from 'drizzle-orm'
import type { Db } from '../../kit/index.js'
import { deployments, type DeploymentRow } from './schema.js'

export const deploymentsRepo = (db: Db) => ({
  get: async (name: string) => (await db.select().from(deployments).where(eq(deployments.name, name)))[0],
  /** The deployment an upload link's token (its sha256) belongs to. */
  byUploadToken: async (hash: string) =>
    (await db.select().from(deployments).where(eq(deployments.uploadToken, hash)))[0],
  byDataToken: async (hash: string) => (await db.select().from(deployments).where(eq(deployments.dataToken, hash)))[0],
  list: (owner?: string) =>
    db
      .select()
      .from(deployments)
      .where(owner === undefined ? undefined : eq(deployments.owner, owner))
      .orderBy(desc(deployments.updatedAt)),
  insert: (row: DeploymentRow) => db.insert(deployments).values(row),
  update: (name: string, change: Partial<Omit<DeploymentRow, 'name'>>) =>
    db
      .update(deployments)
      .set({ ...change, updatedAt: new Date().toISOString() })
      .where(eq(deployments.name, name)),
  remove: (name: string) => db.delete(deployments).where(eq(deployments.name, name)),
})

export type DeploymentsRepo = ReturnType<typeof deploymentsRepo>
