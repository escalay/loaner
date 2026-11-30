/** The counts the daily usage report is made of (docs/telemetry.md): exact here, put in ranges by the kit before sending. */
import { and, count, countDistinct, eq, gte, isNotNull, like } from 'drizzle-orm'
import type { Db } from '../../kit/index.js'
import { apiKeys } from '../../kit/keys/schema.js'
import { telemetryState } from '../../kit/telemetry/schema.js'
import { webhooksTable } from '../../kit/webhooks/store.js'
import { commands } from '../commands/schema.js'
import { machines } from '../machines/schema.js'
import { sharedPorts } from '../ports/share.js'
import { snapshots } from '../snapshots/schema.js'
import { templates } from '../templates/schema.js'

const DAY_MS = 24 * 60 * 60 * 1000

export const usageRepo = (db: Db) => {
  const total = async (query: Promise<{ n: number }[]>) => (await query)[0]?.n ?? 0
  return {
    /** What was made and run over the last 7 days, what is held now, and since when the database exists. */
    counts: async (now = new Date()) => {
      const since = new Date(now.getTime() - 7 * DAY_MS).toISOString()
      const made = (runtime?: string) =>
        total(
          db
            .select({ n: count() })
            .from(machines)
            .where(and(gte(machines.createdAt, since), runtime ? eq(machines.runtime, runtime as never) : undefined)),
        )
      // The usage report's own row is made on the first start: days since then is the server's age
      const [state] = await db.select({ since: telemetryState.since }).from(telemetryState).limit(1)
      return {
        days: state ? Math.floor((now.getTime() - new Date(state.since).getTime()) / DAY_MS) : 0,
        machines: await made(),
        machinesContainer: await made('container'),
        machinesWasm: await made('wasm'),
        commands: await total(db.select({ n: count() }).from(commands).where(gte(commands.startedAt, since))),
        // An app install runs as a command whose script ends by saying where the app's files are
        apps: await total(
          db
            .select({ n: count() })
            .from(commands)
            .where(and(gte(commands.startedAt, since), like(commands.cmd, '%echo "ready: % (files in %'))),
        ),
        forks: await total(
          db
            .select({ n: count() })
            .from(machines)
            .where(and(gte(machines.createdAt, since), isNotNull(machines.forkedFrom))),
        ),
        snapshots: await total(db.select({ n: count() }).from(snapshots).where(gte(snapshots.createdAt, since))),
        running: await total(db.select({ n: count() }).from(machines).where(eq(machines.status, 'running'))),
        templates: await total(db.select({ n: count() }).from(templates)),
        sharedPorts: await total(db.select({ n: count() }).from(sharedPorts)),
        webhooks: await total(db.select({ n: count() }).from(webhooksTable)),
        keys: await total(db.select({ n: count() }).from(apiKeys)),
        // Agents that signed in by OAuth and made a machine: their machines are filed under `agent:<client>`
        agents: await total(
          db
            .select({ n: countDistinct(machines.owner) })
            .from(machines)
            .where(like(machines.owner, 'agent:%')),
        ),
      }
    },
  }
}
