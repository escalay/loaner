/** Starts Machines API: opens the database, builds the app, listens on PORT. */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { stopAllMachines } from './features/machines/pool.js'
import { openDb } from './kit/index.js'
// kit:imports

const stateDir = process.env.STATE_DIR ?? '.state'
mkdirSync(stateDir, { recursive: true })
// A node:sqlite file by default; to move to Turso or D1, open its Drizzle database here and pass it in
const db = await openDb(process.env.DATABASE_FILE ?? `file:${join(stateDir, 'state.sqlite')}`)
// The connection itself, unless ADDRESS_HEADER names the header a proxy the app is reachable only through sets
const header = process.env.ADDRESS_HEADER
const app = await createApp({ db, env: process.env, address: header ? { header } : 'socket' })
const port = Number(process.env.PORT ?? 4400)
// OAuth is off without its key, so a start says so rather than leave agents a bare 404
if (!process.env.OAUTH_SIGNING_KEY)
  console.log(
    'OAuth is off: set OAUTH_SIGNING_KEY (`npx @escalay/kit env --write` makes .env with one, which `pnpm dev` reads) to let agents sign in',
  )
serve({ fetch: app.fetch, hostname: '0.0.0.0', port }, (info) =>
  console.log(`machines-api → http://localhost:${info.port} (/docs, /llms.txt, /mcp)`),
)
// Wasm machines live in this process: power them off cleanly on the way out, so none is left marked running.
// Containers outlive it: they keep running, and the next start adopts them
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    void stopAllMachines('the server stopped', { keepAdoptable: true }).finally(() => process.exit(0))
  })
// kit:schedule
