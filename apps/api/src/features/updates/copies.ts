/**
 * Whole copies of what can't be made again, for a backup tool to take off this server: Loaner's database and the
 * database of each artifact and app, in `backups/latest` in the state folder. SQLite files copied while they are
 * written to can be torn, so a backup takes these and the artifacts' files, never the live databases. Each hour, only
 * what changed since its last copy.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const SUFFIXES = ['', '-wal'] as const
const changedAt = (file: string) =>
  Math.max(...SUFFIXES.map((suffix) => (existsSync(`${file}${suffix}`) ? statSync(`${file}${suffix}`).mtimeMs : 0)))

const copyOf = (from: string, to: string) => {
  if (existsSync(to) && statSync(to).mtimeMs >= changedAt(from)) return false
  const coming = `${to}.coming`
  rmSync(coming, { force: true })
  const db = new DatabaseSync(from, { readOnly: true })
  try {
    db.exec(`pragma busy_timeout = 1000; vacuum into '${coming.replaceAll("'", "''")}'`)
  } finally {
    db.close()
  }
  renameSync(coming, to)
  return true
}

/** Brings `backups/latest` up to date; answers how many copies it made. */
export const copyDatabases = async (stateDir: string, databaseFile: string) => {
  const latest = join(stateDir, 'backups', 'latest')
  const data = join(stateDir, 'data')
  mkdirSync(join(latest, 'data'), { recursive: true })
  const live = existsSync(data) ? readdirSync(data).filter((file) => file.endsWith('.sqlite')) : []
  // A database that is gone leaves no copy behind
  for (const file of readdirSync(join(latest, 'data'))) if (!live.includes(file)) rmSync(join(latest, 'data', file))
  const pairs: [string, string][] = [
    [databaseFile, join(latest, 'state.sqlite')],
    ...live.map((file): [string, string] => [join(data, file), join(latest, 'data', file)]),
  ]
  let made = 0
  for (const [from, to] of pairs) {
    try {
      if (copyOf(from, to)) made++
    } catch (error) {
      console.error(`backups: ${from} could not be copied: ${(error as Error).message}`)
    }
    // Each copy holds the server up for a moment: let requests through between them
    await new Promise((resolve) => setImmediate(resolve))
  }
  return made
}
