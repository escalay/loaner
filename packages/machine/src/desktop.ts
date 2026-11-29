import { createEvents, newRunId } from './events.js'
import { fileVerbs } from './files.js'
import type { Exec, Machine, RunResult } from './machine.js'
import { SETUP_LINE, findExit, lastMarker } from './prompt-marker.js'
import { statsReader } from './stats.js'

/** The slice of unkernel's window.KW the desktop adapter needs. */
export interface DesktopHost {
  windows: {
    list(): { n: number; name: string; state: string }[]
    open(opts: { name?: string; select?: boolean; window?: string }): Promise<{ n: number }>
    send(n: number, data: string): void
    text(n: number): string
  }
  ready(): Promise<{ exec: Exec }>
}

export interface DesktopOptions {
  /** The tab's name, also how it is found again after a reload. */
  tabName?: string
  /** Where the tab opens: a Terminal window's id, or "new". */
  window?: string
  pollMs?: number
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Polls `look` until it returns something, or gives up after timeoutMs. */
const pollUntil = async <T>(look: () => T | null, timeoutMs: number, pollMs: number) => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const found = look()
    if (found) return found
    if (Date.now() > deadline) return null
    await sleep(pollMs)
  }
}

/** Retries vm.exec while the guest's kwtty is still starting (it can lag KW.ready()). */
const patientExec = (exec: Exec): Exec => async (file, args, opts) => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await exec(file, args, opts)
    } catch (error) {
      if (attempt >= 60) throw error
      await sleep(500)
    }
  }
}

/** The machine on the unkernel desktop: commands type into a visible tab you can watch. */
export const desktopMachine = async (host: DesktopHost, opts: DesktopOptions = {}): Promise<Machine> => {
  const { tabName = 'agent', pollMs = 150 } = opts
  const vm = await host.ready()
  const exec = patientExec(vm.exec.bind(vm))
  const events = createEvents()
  let tab: number | null = null
  let count = 0
  let queue: Promise<unknown> = Promise.resolve()

  const ensureTab = async () => {
    const open = host.windows.list().find((t) => t.n === tab && t.state === 'open')
    if (open) return open.n
    const existing = host.windows.list().find((t) => t.name === tabName && t.state === 'open')
    tab = existing?.n ?? (await host.windows.open({ name: tabName, select: false, window: opts.window })).n
    if (!existing || lastMarker(host.windows.text(tab)) === 0) {
      host.windows.send(tab, SETUP_LINE)
      await pollUntil(() => lastMarker(host.windows.text(tab!)) || null, 30_000, pollMs)
    }
    count = lastMarker(host.windows.text(tab))
    return tab
  }

  const runNow = async (cmd: string, timeoutMs: number): Promise<RunResult> => {
    const n = await ensureTab()
    const expected = count + 1
    const runId = newRunId()
    events.emit({ type: 'run.start', runId, cmd })
    host.windows.send(n, `${cmd.replace(/\n+$/, '')}\n`)
    let done = await pollUntil(() => findExit(host.windows.text(n), expected), timeoutMs, pollMs)
    const timedOut = !done
    if (timedOut) {
      host.windows.send(n, '\x03')
      done = await pollUntil(() => findExit(host.windows.text(n), expected), 5_000, pollMs)
    }
    count = Math.max(count, lastMarker(host.windows.text(n)))
    const result = { runId, output: done?.output ?? '', exitCode: timedOut ? null : (done?.exitCode ?? null), timedOut }
    events.emit({ type: 'run.end', runId, exitCode: result.exitCode, timedOut })
    return result
  }

  /** One command at a time: the tab is a single shell. */
  const run: Machine['run'] = (cmd, runOpts = {}) => {
    const next = queue.then(() => runNow(cmd, runOpts.timeoutMs ?? 60_000))
    queue = next.catch(() => undefined)
    return next
  }

  return {
    id: 'desktop',
    run,
    ...fileVerbs(exec, events),
    on: events.on,
    stats: statsReader(exec),
    get tab() {
      return tab
    },
  } as Machine & { readonly tab: number | null }
}
