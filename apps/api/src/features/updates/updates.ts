/**
 * Updates: once a day Loaner asks for the newest version with one plain request (no id, no report; it works with
 * telemetry off), and shows it with its release notes. It never updates itself and never reaches the host's Docker:
 * asked to update, it writes a request into `<state>/updates` and the updater beside it carries it out, checking the
 * release's signature first, so the version asked for is only a hint. Where no updater runs (Coolify), the platform's
 * deploy hook is called instead. The contract with the updater: escalay/selfhost-kit's updater/README.md.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from '@hono/zod-openapi'
import { ProblemError } from '../../kit/index.js'
import { PATH, StatusSchema } from './routes.js'
import { compareVersions } from './upgrade.js'

export const DEFAULT_URL = 'https://pulse.escalay.space/v1/loaner/latest'
const RELEASES = 'https://github.com/escalay/loaner/releases'
export const DOCS = 'https://github.com/escalay/loaner/blob/main/docs/updates.md'
export const MANUAL = `curl -fsSL -o docker-compose.yml ${RELEASES}/latest/download/docker-compose.yml\ndocker compose pull && docker compose up -d`
const CHECK_TIMEOUT_MS = 5000
const HOOK_TIMEOUT_MS = 10_000
const PRESENT_MS = 90_000
const SHOWN = 20
const VERSION_SHAPE = /^\d+\.\d+\.\d+$/

export type UpdatesEnv = {
  LOANER_UPDATE_CHECK?: string
  LOANER_AUTO_UPDATE?: string
  LOANER_UPDATE_URL?: string
  LOANER_UPDATE_HOOK?: string
  LOANER_UPDATE_HOOK_TOKEN?: string
}
type Switches = { check?: boolean; auto?: boolean }
type Latest = { version: string; checkedAt: string }
export type Run = z.infer<typeof StatusSchema>

const UpdaterSchema = z.object({ at: z.string(), version: z.string() })
const SwitchesSchema = z.object({ check: z.boolean().optional(), auto: z.boolean().optional() })
const LatestSchema = z.object({ version: z.string(), checkedAt: z.string() })

const off = (value: string | undefined) => /^(off|false|0|no)$/i.test(value ?? '')
const on = (value: string | undefined) => /^(on|true|1|yes)$/i.test(value ?? '')

/** A JSON file, or null when it is missing, half-written or not what it should be. */
const readJson = <T>(path: string, schema: z.ZodType<T>): T | null => {
  try {
    const parsed = schema.safeParse(JSON.parse(readFileSync(path, 'utf8')))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Writes a JSON file whole or not at all. */
const writeJson = (path: string, value: unknown) => {
  const draft = `${path}.${randomUUID()}.tmp`
  writeFileSync(draft, `${JSON.stringify(value)}\n`)
  renameSync(draft, path)
}

/** The runs in `history.jsonl`, newest first; a line that isn't a run is skipped. */
const readHistory = (path: string): Run[] => {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return []
  }
  return text
    .split('\n')
    .flatMap((line) => {
      try {
        const parsed = StatusSchema.safeParse(JSON.parse(line))
        return parsed.success ? [parsed.data] : []
      } catch {
        return []
      }
    })
    .reverse()
}

export const createUpdates = ({
  env,
  stateDir,
  current,
  fetchImpl = fetch,
}: {
  env: UpdatesEnv
  stateDir: string
  current: string
  fetchImpl?: typeof fetch
}) => {
  const url = env.LOANER_UPDATE_URL || DEFAULT_URL
  const dir = join(stateDir, 'updates')
  mkdirSync(dir, { recursive: true })
  const hook = env.LOANER_UPDATE_HOOK || null
  const settingsFile = join(dir, 'settings.json')
  const latestFile = join(dir, 'latest.json')

  const switches = () => {
    const kept = readJson(settingsFile, SwitchesSchema) ?? {}
    return { check: kept.check ?? !off(env.LOANER_UPDATE_CHECK), auto: kept.auto ?? on(env.LOANER_AUTO_UPDATE) }
  }
  const latest = () => readJson(latestFile, LatestSchema)
  const updater = (now: Date) => {
    const beat = readJson(join(dir, 'updater.json'), UpdaterSchema)
    const age = beat ? now.getTime() - new Date(beat.at).getTime() : Number.NaN
    return { present: age < PRESENT_MS, version: beat?.version ?? null }
  }
  const status = () => readJson(join(dir, 'status.json'), StatusSchema)
  const newerThanCurrent = (version: string) => compareVersions(version, current) > 0

  const view = (now = new Date()) => {
    const { check, auto } = switches()
    const known = latest()
    const beside = updater(now)
    return {
      current,
      latest: known && { ...known, notes: `${RELEASES}/tag/v${known.version}` },
      newer: Boolean(known && newerThanCurrent(known.version)),
      check,
      auto,
      checkUrl: url,
      updater: beside,
      hook: Boolean(hook),
      how: (beside.present ? 'updater' : hook ? 'hook' : 'manual') as 'updater' | 'hook' | 'manual',
      manual: MANUAL,
      docs: DOCS,
      status: status(),
      history: readHistory(join(dir, 'history.jsonl')).slice(0, SHOWN),
    }
  }

  /**
   * Asks for the newest version and keeps the answer (null while nothing is released); throws saying what came back
   * when it isn't a version.
   */
  const check = async (now = new Date()) => {
    const response = await fetchImpl(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`${url} answered ${response.status}`)
    const answer = (await response.json().catch(() => null)) as { latest?: unknown } | null
    const version = answer?.latest
    // Nothing released yet: not a failure, and nothing to keep
    if (version === null) return null
    if (typeof version !== 'string' || !VERSION_SHAPE.test(version))
      throw new Error(`${url} didn’t name a version (it must answer {"latest":"1.2.3"})`)
    const found: Latest = { version, checkedAt: now.toISOString() }
    writeJson(latestFile, found)
    return found
  }

  /** Leaves the request where the updater looks, whole or not at all. */
  const leave = (version: string, now: Date) => {
    const request = { id: randomUUID(), version, at: now.toISOString() }
    writeJson(join(dir, 'request.json'), request)
    return request
  }

  const callHook = async (target: string) => {
    const token = env.LOANER_UPDATE_HOOK_TOKEN
    // The address can carry a secret of its own, so neither it nor the token is ever said
    const response = await fetchImpl(target, {
      method: 'POST',
      headers: token ? { authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(HOOK_TIMEOUT_MS),
    }).catch(() => null)
    if (!response?.ok)
      throw new ProblemError('upstream', {
        detail: `The deploy hook (LOANER_UPDATE_HOOK) ${response ? `answered ${response.status}` : 'couldn’t be reached'}, so no update started. Check the hook where this server is hosted, then try again.`,
        headers: { 'Retry-After': '30' },
      })
  }

  return {
    current,
    view,
    check,
    /** The daily job: says what it did in one sentence, for the log. */
    daily: async (now = new Date()) => {
      const { check: checks, auto } = switches()
      if (!checks) return 'off: the daily check is switched off'
      const newest = await check(now)
      if (!newest) return 'nothing released yet'
      const { version } = newest
      if (!newerThanCurrent(version)) return `up to date: ${current} is the newest`
      const found = `${version} is out (this is ${current})`
      if (!auto) return found
      if (!updater(now).present) return `${found}; automatic updates need the updater, which isn’t running`
      if (status()?.state === 'working') return `${found}; an update is already under way`
      const tried = readHistory(join(dir, 'history.jsonl')).find(
        (run) => run.to === version && (run.state === 'failed' || run.state === 'refused'),
      )
      if (tried)
        return `${found}; not tried again by itself, since the last update to it ${tried.state === 'failed' ? 'failed' : 'was refused'}`
      leave(version, now)
      return `${found}; asked the updater to install it`
    },
    change: (given: Switches, now = new Date()) => {
      if (given.auto && !updater(now).present)
        throw new ProblemError('conflict', {
          detail: `Automatic updates need the updater container beside this server, and none has written in the last 90 seconds. It ships with the Docker Compose install: ${DOCS}`,
        })
      const kept = readJson(settingsFile, SwitchesSchema) ?? {}
      writeJson(settingsFile, {
        ...kept,
        ...(given.check === undefined ? {} : { check: given.check }),
        ...(given.auto === undefined ? {} : { auto: given.auto }),
      })
    },
    /** Asks for an update to a version, or to the newest known; throws the 409 that says why not. */
    request: async (wanted: string | undefined, now = new Date()) => {
      const version = wanted ?? latest()?.version
      if (!version)
        throw new ProblemError('conflict', {
          detail: `No newer version is known yet. Check first (POST ${PATH}/check), or name one as {"version":"1.2.3"}.`,
        })
      if (!VERSION_SHAPE.test(version))
        throw new ProblemError('conflict', {
          detail: `${version.slice(0, 40)} isn’t a version: write it as 1.2.3, without a v.`,
        })
      if (!newerThanCurrent(version))
        throw new ProblemError('conflict', {
          detail: `This is Loaner ${current}, and ${version} isn’t newer: there is nothing to update to. An older version is never installed over newer data.`,
        })
      const last = status()
      if (last?.state === 'working')
        throw new ProblemError('conflict', {
          detail: `An update to ${last.to} is already under way (${last.step}). Follow it at GET ${PATH}.`,
        })
      if (updater(now).present) return void leave(version, now)
      if (hook) return callHook(hook)
      throw new ProblemError('conflict', {
        detail: `Nothing here can carry out an update: no updater runs beside this server and no deploy hook is set. Update by hand where it runs: ${MANUAL.replaceAll('\n', ' && ')} (${DOCS}).`,
      })
    },
  }
}

export type Updates = ReturnType<typeof createUpdates>
