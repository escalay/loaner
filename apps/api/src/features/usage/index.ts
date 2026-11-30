/**
 * The daily anonymous usage report (docs/telemetry.md), through the kit's telemetry part: its fields are Pulse's
 * schema 1 for Loaner, which never changes; a new field is a new schema number.
 */
import type { Db } from '../../kit/index.js'
import { countRange, dayRange, telemetry } from '../../kit/telemetry/index.js'
import { usageRepo } from './repo.js'

export const COLLECTOR = 'https://pulse.escalay.space'
export const INSTALLS = ['compose', 'coolify', 'docker', 'source', 'other'] as const

/** What runs here, beside the counts: known when the app is made, not from the database. */
export type Setup = {
  install: string | undefined
  publicHost: string | undefined
  runtimes: string[]
  gvisor: boolean
  engines: number
  auth: 'keys' | 'open'
  oauth: boolean
}

/** The report for this server: every field of the schema, each a range, a yes or no, or one of its choices. */
export const reportOf = async (db: Db, setup: Setup) => {
  const n = await usageRepo(db).counts()
  return {
    install: INSTALLS.includes(setup.install as never) ? setup.install! : setup.install ? 'other' : 'source',
    arch: process.arch === 'x64' || process.arch === 'arm64' ? process.arch : 'other',
    age: dayRange(n.days),
    https: Boolean(setup.publicHost && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(setup.publicHost)),
    containers: setup.runtimes.includes('container'),
    wasm: setup.runtimes.includes('wasm'),
    gvisor: setup.gvisor,
    engines: countRange(setup.engines),
    auth: setup.auth,
    oauth: setup.oauth,
    keys: countRange(n.keys),
    agents: countRange(n.agents),
    machines: countRange(n.machines),
    machines_container: countRange(n.machinesContainer),
    machines_wasm: countRange(n.machinesWasm),
    commands: countRange(n.commands),
    forks: countRange(n.forks),
    snapshots: countRange(n.snapshots),
    apps: countRange(n.apps),
    machines_running: countRange(n.running),
    templates: countRange(n.templates),
    shared_ports: countRange(n.sharedPorts),
    webhooks: countRange(n.webhooks),
  }
}

/** The kit's usage report, set up for Loaner. */
export const usageReport = ({
  version,
  setup,
  url = COLLECTOR,
  switch: owned,
}: {
  version: string
  setup: Setup
  url?: string
  switch: Parameters<typeof telemetry>[0]['switch']
}) =>
  telemetry({
    product: 'loaner',
    schemaVersion: 1,
    version,
    url,
    collect: (db) => reportOf(db, setup),
    choices: { install: INSTALLS, arch: ['x64', 'arm64', 'other'], auth: ['keys', 'open'] },
    ...(owned ? { switch: owned } : {}),
  })

/** The environment's switches as the kit reads them: LOANER_TELEMETRY=off, TELEMETRY=off or DO_NOT_TRACK=1. */
export const telemetryEnv = (env: { LOANER_TELEMETRY?: string; TELEMETRY?: string; DO_NOT_TRACK?: string }) => ({
  TELEMETRY: env.LOANER_TELEMETRY ?? env.TELEMETRY,
  DO_NOT_TRACK: env.DO_NOT_TRACK,
})
