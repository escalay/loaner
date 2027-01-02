/** Artifacts in the database: the only place they are queried. */
import { and, desc, eq, inArray, like, lt, or } from 'drizzle-orm'
import type { Db } from '../../kit/index.js'
import {
  artifacts,
  artifactUploads,
  artifactVersions,
  type ArtifactUpload,
  type ArtifactRow,
  type ArtifactVersionRow,
} from './schema.js'

export const artifactsRepo = (db: Db) => ({
  get: async (name: string) => (await db.select().from(artifacts).where(eq(artifacts.name, name)))[0],
  /** The newest first, one more than `limit` so the caller knows whether there is a next page. */
  list: ({ owner, after, limit }: { owner?: string; after?: { createdAt: string; name: string }; limit: number }) =>
    db
      .select()
      .from(artifacts)
      .where(
        and(
          owner === undefined ? undefined : eq(artifacts.owner, owner),
          after
            ? or(
                lt(artifacts.createdAt, after.createdAt),
                and(eq(artifacts.createdAt, after.createdAt), lt(artifacts.name, after.name)),
              )
            : undefined,
        ),
      )
      .orderBy(desc(artifacts.createdAt), desc(artifacts.name))
      .limit(limit + 1),
  insert: (row: ArtifactRow) => db.insert(artifacts).values(row),
  update: (name: string, change: Partial<Omit<ArtifactRow, 'name'>>) =>
    db.update(artifacts).set(change).where(eq(artifacts.name, name)),
  remove: async (name: string) => {
    await db.delete(artifacts).where(eq(artifacts.name, name))
    await db.delete(artifactVersions).where(eq(artifactVersions.artifact, name))
  },
  version: async (name: string, version: number) =>
    (
      await db
        .select()
        .from(artifactVersions)
        .where(and(eq(artifactVersions.artifact, name), eq(artifactVersions.version, version)))
    )[0],
  versions: (name: string) =>
    db
      .select()
      .from(artifactVersions)
      .where(eq(artifactVersions.artifact, name))
      .orderBy(desc(artifactVersions.version)),
  insertVersion: (row: ArtifactVersionRow) => db.insert(artifactVersions).values(row),
  removeVersions: (name: string, versions: number[]) =>
    db
      .delete(artifactVersions)
      .where(and(eq(artifactVersions.artifact, name), inArray(artifactVersions.version, versions))),
  addUpload: async (row: ArtifactUpload) => {
    await db.delete(artifactUploads).where(lt(artifactUploads.until, Date.now()))
    await db.insert(artifactUploads).values(row)
  },
  upload: async (hash: string) => (await db.select().from(artifactUploads).where(eq(artifactUploads.hash, hash)))[0],
  nameUpload: (hash: string, name: string) =>
    db.update(artifactUploads).set({ name }).where(eq(artifactUploads.hash, hash)),
  /** Whether any version of any artifact still holds this blob. */
  holds: async (sha256: string) =>
    (
      await db
        .select({ artifact: artifactVersions.artifact })
        .from(artifactVersions)
        .where(like(artifactVersions.files, `%${sha256}%`))
        .limit(1)
    ).length > 0,
})

export type ArtifactsRepo = ReturnType<typeof artifactsRepo>
