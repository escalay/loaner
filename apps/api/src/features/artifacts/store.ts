/**
 * Publishing artifacts: each publish is a new version, a list of files whose bytes are blobs on disk named by their
 * sha256, so versions share what didn't change and a rollback copies nothing. A change names the version it was made
 * from and is refused when that isn't the live one any more. Changes run one at a time, so the check and the write
 * can't be split by another.
 */
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ProblemError, randomLetters, type Db } from '../../kit/index.js'
import { deploymentsRepo } from '../deployments/repo.js'
import { applyEdit, type Replace } from '../files/edit.js'
import { fileOf, INDEX, nextFiles, titleOf, type FileBytes, type FileInput } from './files.js'
import { artifactsRepo } from './repo.js'
import type { ArtifactFile, ArtifactRow } from './schema.js'

export const DEFAULT_KEPT_VERSIONS = 50

/** Runs what it is given one after another, whether or not the one before failed. */
const oneAtATime = () => {
  let last: Promise<unknown> = Promise.resolve()
  return <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work, work)
    last = next.catch(() => undefined)
    return next
  }
}

interface Publisher {
  by: string | null
  label?: string
}

export const createArtifacts = ({
  db,
  dir,
  keepVersions = DEFAULT_KEPT_VERSIONS,
}: {
  db: Db
  /** Where the blobs are kept. */
  dir: string
  keepVersions?: number
}) => {
  const repo = artifactsRepo(db)
  const listeners = new Map<string, Set<(version: number) => void>>()

  const inTurn = oneAtATime()
  const blobPath = (sha256: string) => join(dir, sha256.slice(0, 2), sha256)

  const keep = async ({ sha256, content }: FileBytes) => {
    const path = blobPath(sha256)
    if (await stat(path).catch(() => undefined)) return
    await mkdir(join(dir, sha256.slice(0, 2)), { recursive: true })
    // Whole or not at all: a crash half way never leaves a blob that isn't what its name says
    const partial = `${path}.${randomLetters(8)}`
    await writeFile(partial, content)
    await rename(partial, path)
  }
  const dropUnheld = async (files: ArtifactFile[]) => {
    for (const sha256 of new Set(files.map((file) => file.sha256)))
      if (!(await repo.holds(sha256))) await rm(blobPath(sha256), { force: true })
  }
  const read = (file: ArtifactFile) => readFile(blobPath(file.sha256))

  const filesOf = async (name: string, version: number) => {
    const row = await repo.version(name, version)
    if (!row)
      throw new ProblemError('not_found', {
        detail: `${name} has no version ${version} (the newest ${keepVersions} are kept): list its versions.`,
      })
    return row.files
  }

  /** The live artifact, or a 409 when `baseVersion` is no longer its version. */
  const unchanged = async (name: string, baseVersion: number) => {
    const row = await repo.get(name)
    if (!row) throw new ProblemError('not_found', { detail: `No artifact "${name}".` })
    if (row.version !== baseVersion)
      throw new ProblemError('conflict', {
        detail: `${name} is at version ${row.version}, and this change was made from version ${baseVersion}: read it again, redo the change on what is there now, and send baseVersion ${row.version}.`,
        extensions: { version: row.version },
      })
    return row
  }

  /** Makes `files` the next version of an artifact, and drops the versions past the ones kept. */
  const publishNext = async (row: ArtifactRow, files: ArtifactFile[], title: string, { by, label }: Publisher) => {
    const at = new Date().toISOString()
    const next = { ...row, title, version: row.version + 1, updatedAt: at }
    await repo.insertVersion({
      artifact: row.name,
      version: next.version,
      label: label ?? null,
      publishedBy: by,
      files,
      createdAt: at,
    })
    await repo.update(row.name, next)
    for (const listener of listeners.get(row.name) ?? []) listener(next.version)

    const old = (await repo.versions(row.name)).slice(keepVersions)
    if (old.length) {
      await repo.removeVersions(
        row.name,
        old.map((one) => one.version),
      )
      await dropUnheld(old.flatMap((one) => one.files))
    }
    return next
  }

  const indexTitle = async (files: ArtifactFile[]) =>
    titleOf((await read(files.find((file) => file.path === INDEX)!)).toString('utf8'))

  return {
    get: repo.get,
    list: repo.list,
    versions: repo.versions,
    addUpload: repo.addUpload,
    upload: repo.upload,
    nameUpload: repo.nameUpload,
    filesOf,
    read,
    /** Hears each new version's number, until the returned function is called. */
    listen: (name: string, listener: (version: number) => void) => {
      const all = listeners.get(name) ?? new Set()
      listeners.set(name, all.add(listener))
      return () => {
        all.delete(listener)
        if (!all.size && listeners.get(name) === all) listeners.delete(name)
      }
    },

    create: ({
      name,
      title,
      files,
      owner,
      before,
      ...publisher
    }: {
      name?: string
      title?: string
      files: FileInput[]
      owner: string | null
      /** Runs with its name before it is online: where a password goes on. */
      before?: (name: string) => Promise<void>
    } & Publisher) =>
      inTurn(async () => {
        const slug = name ?? randomLetters(24)
        if ((await repo.get(slug)) || (await deploymentsRepo(db).get(slug)))
          throw new ProblemError('conflict', { detail: `"${slug}" is taken. Pick another name.` })
        const sent = files.map(fileOf)
        const made = nextFiles([], sent)
        for (const file of sent) await keep(file)
        const at = new Date().toISOString()
        const row: ArtifactRow = {
          name: slug,
          title: title ?? (await indexTitle(made)) ?? slug,
          owner,
          version: 1,
          createdAt: at,
          updatedAt: at,
        }
        await repo.insertVersion({
          artifact: slug,
          version: 1,
          label: publisher.label ?? null,
          publishedBy: publisher.by,
          files: made,
          createdAt: at,
        })
        await before?.(slug)
        await repo.insert(row)
        return row
      }),

    /** Publishes changed files over the live version; `replace` keeps none of the ones not sent. */
    publish: ({
      name,
      baseVersion,
      files,
      remove,
      replace,
      title,
      ...publisher
    }: {
      name: string
      baseVersion: number
      files: FileInput[]
      remove?: string[]
      replace?: boolean
      title?: string
    } & Publisher) =>
      inTurn(async () => {
        const row = await unchanged(name, baseVersion)
        const sent = files.map(fileOf)
        const next = nextFiles(replace ? [] : await filesOf(name, row.version), sent, remove)
        for (const file of sent) await keep(file)
        return publishNext(row, next, title ?? (await indexTitle(next)) ?? row.title, publisher)
      }),

    /** Replaces text in one file of the live version, every edit or none. */
    edit: ({
      name,
      baseVersion,
      path,
      edits,
      ...publisher
    }: { name: string; baseVersion: number; path: string; edits: Replace[] } & Publisher) =>
      inTurn(async () => {
        const row = await unchanged(name, baseVersion)
        const files = await filesOf(name, row.version)
        const file = files.find((one) => one.path === path)
        if (!file) throw new ProblemError('not_found', { detail: `${name} has no file ${path}.` })
        const { content, changed } = applyEdit((await read(file)).toString('utf8'), { edits })
        const sent = fileOf({ path, content })
        await keep(sent)
        const next = nextFiles(files, [sent])
        const title = path === INDEX ? (titleOf(content) ?? row.title) : row.title
        return { row: await publishNext(row, next, title, publisher), content, changed }
      }),

    /** Publishes an earlier version's files again, as a new version: nothing published since is lost. */
    restore: ({
      name,
      baseVersion,
      version,
      ...publisher
    }: { name: string; baseVersion: number; version: number } & Publisher) =>
      inTurn(async () => {
        const row = await unchanged(name, baseVersion)
        const files = await filesOf(name, version)
        return publishNext(row, files, (await indexTitle(files)) ?? row.title, {
          ...publisher,
          label: publisher.label ?? `Back to version ${version}`,
        })
      }),

    remove: (name: string) =>
      inTurn(async () => {
        const versions = await repo.versions(name)
        await repo.remove(name)
        await dropUnheld(versions.flatMap((one) => one.files))
      }),
  }
}

export type Artifacts = ReturnType<typeof createArtifacts>
