/** Starts Loaner: opens the database, builds the app, listens on PORT. */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { createApp, VERSION } from './app.js'
import { stopAllMachines } from './features/machines/pool.js'
import { copyDatabases } from './features/updates/copies.js'
import { prepareUpgrade } from './features/updates/upgrade.js'
import { createUpdates } from './features/updates/updates.js'
import { openDb } from './kit/index.js'
// kit:imports

const stateDir = process.env.STATE_DIR ?? '.state'
mkdirSync(stateDir, { recursive: true })
// A node:sqlite file by default; to move to Turso or D1, open its Drizzle database here and pass it in
const databaseUrl = process.env.DATABASE_FILE ?? `file:${join(stateDir, 'state.sqlite')}`
// Before any migration: a newer version backs the database up first, an older one refuses data a newer one wrote,
// and an update that never came up is undone (docs/updates.md)
const upgrade = prepareUpgrade(stateDir, databaseUrl.replace(/^file:/, ''), VERSION)
if (upgrade.problem) {
  console.error(upgrade.problem)
  process.exit(1)
}
if (upgrade.undone) console.log(`An update to ${upgrade.undone} never came up, so its data was put back from before it`)
if (upgrade.restored) console.log('The updater rolled an update back: the data from before it is in place again')
const db = await openDb(databaseUrl)
// The connection itself, unless ADDRESS_HEADER names the header a proxy the app is reachable only through sets
const header = process.env.ADDRESS_HEADER
const app = await createApp({ db, env: process.env, address: header ? { header } : 'socket' })
const port = Number(process.env.PORT ?? 4400)
// OAuth is off without its key, so a start says so rather than leave agents a bare 404
if (!process.env.OAUTH_SIGNING_KEY)
  console.log(
    'OAuth is off: set OAUTH_SIGNING_KEY (`npx @escalay/kit env --write` makes .env with one, which `pnpm dev` reads) to let agents sign in',
  )
serve({ fetch: app.fetch, hostname: '0.0.0.0', port }, (info) => {
  // Up: this version is now the one on record, so the next newer one backs up before it migrates
  upgrade.stamp()
  console.log(`loaner ${VERSION} → http://localhost:${info.port} (/docs, /llms.txt, /mcp)`)
})
// Wasm machines live in this process: power them off cleanly on the way out, so none is left marked running.
// Containers outlive it: they keep running, and the next start adopts them
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    void stopAllMachines('the server stopped', { keepAdoptable: true }).finally(() => process.exit(0))
  })
// The daily check for a newer version (and an automatic update, when switched on): a minute after start, then daily
const updates = createUpdates({ env: process.env, stateDir, current: VERSION })
const checkDaily = () =>
  updates.daily().then(
    (said) => console.log(`updates: ${said}`),
    (error: unknown) =>
      console.log(`updates: the check failed: ${error instanceof Error ? error.message : String(error)}`),
  )
setTimeout(checkDaily, 60_000).unref()
setInterval(checkDaily, 24 * 60 * 60 * 1000).unref()
// The usage report (docs/telemetry.md): asked hourly, sent at most once a UTC day and never in the first 24 hours
const reportUsage = () =>
  app.sendUsage().then(
    ({ sent, why }) => sent && console.log(`usage report: ${why}`),
    (error: unknown) => console.log(`usage report: ${error instanceof Error ? error.message : String(error)}`),
  )
setInterval(reportUsage, 60 * 60 * 1000).unref()
// Whole copies of the databases for a backup to take (docs/backups.md): a minute after start, then hourly
const copyNow = () =>
  copyDatabases(stateDir, databaseUrl.replace(/^file:/, '')).catch((error: unknown) =>
    console.error(`backups: ${String(error)}`),
  )
setTimeout(copyNow, 60_000).unref()
setInterval(copyNow, 60 * 60 * 1000).unref()
// kit:schedule
