/** The artifacts tables: a page (or a small site of files) at a URL of its own, and every version published of it. */
import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { PEOPLE_MIGRATION } from './people.js'

/** One file of a version: its bytes are a blob named by their sha256, shared by every version that holds them. */
export interface ArtifactFile {
  path: string
  sha256: string
  bytes: number
  type: string
}

export const artifacts = sqliteTable('artifacts', {
  /** Its name in its URL: 24 random letters and digits, or one its maker chose. */
  name: text('name').primaryKey(),
  title: text('title').notNull(),
  owner: text('owner'),
  /** The version its URL serves. */
  version: integer('version').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const artifactVersions = sqliteTable(
  'artifact_versions',
  {
    artifact: text('artifact').notNull(),
    version: integer('version').notNull(),
    /** What changed, in its publisher's words. */
    label: text('label'),
    publishedBy: text('published_by'),
    files: text('files', { mode: 'json' }).$type<ArtifactFile[]>().notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.artifact, table.version] })],
)

/** Links that publish a folder, by the hash of their token. */
export const artifactUploads = sqliteTable('artifact_uploads', {
  hash: text('hash').primaryKey(),
  /** The artifact it publishes to; one is made, and named here, when the first folder arrives. */
  name: text('name'),
  title: text('title'),
  owner: text('owner'),
  by: text('made_by'),
  until: integer('until').notNull(),
})
export type ArtifactUpload = typeof artifactUploads.$inferSelect

export const ARTIFACTS_MIGRATIONS = [
  'create table if not exists artifacts (name text primary key, title text not null, owner text, version integer not null, created_at text not null, updated_at text not null); create index if not exists artifacts_by_owner on artifacts (owner, created_at); create table if not exists artifact_versions (artifact text not null, version integer not null, label text, published_by text, files text not null, created_at text not null, primary key (artifact, version))',
  PEOPLE_MIGRATION,
  'create table if not exists artifact_uploads (hash text primary key, name text, title text, owner text, made_by text, until integer not null)',
] as const

export type ArtifactRow = typeof artifacts.$inferSelect
export type ArtifactVersionRow = typeof artifactVersions.$inferSelect
