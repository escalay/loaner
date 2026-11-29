import { createEvents, newRunId } from './events.js'
import { fileVerbs } from './files.js'
import type { Exec, Machine, RunResult } from './machine.js'
import { statsReader } from './stats.js'

export interface SdkMachineOptions {
  id?: string
  /** Who commands run as; default the distro's own user. */
  user?: string
}

const OUTPUT_LIMIT = 8 * 1024
/** Runs $2 in the home folder with stderr merged in, stopped by the guest's `timeout` after $1 seconds. */
const RUN_SH = 'cd ~ 2>/dev/null; exec 2>&1; exec timeout "$1" /bin/sh -c "$2"'
const TIMED_OUT = 124

let machineCount = 0

/**
 * A machine with no UI: any unkernel kernel handle (browser worker or Node) with exact
 * output through vm.exec. Nothing is typed into a terminal, so nothing is shown.
 */
export const sdkMachine = (vm: { exec: Exec }, opts: SdkMachineOptions = {}): Machine => {
  const exec: Exec = (file, args, execOpts) => vm.exec(file, args, execOpts)
  const events = createEvents()

  const run = async (cmd: string, { timeoutMs = 60_000 } = {}): Promise<RunResult> => {
    const runId = newRunId()
    events.emit({ type: 'run.start', runId, cmd })
    const seconds = String(Math.max(1, Math.ceil(timeoutMs / 1000)))
    const r = await exec('/bin/sh', ['-c', RUN_SH, 'sh', seconds, cmd], { user: opts.user })
    const timedOut = r.exitCode === TIMED_OUT
    const output = r.stdout.replace(/\n+$/, '')
    const result = {
      runId,
      output: output.length > OUTPUT_LIMIT ? `[first ${output.length - OUTPUT_LIMIT} bytes cut]\n${output.slice(-OUTPUT_LIMIT)}` : output,
      exitCode: timedOut ? null : r.exitCode,
      timedOut,
    }
    events.emit({ type: 'run.end', runId, exitCode: result.exitCode, timedOut })
    return result
  }

  return { id: opts.id ?? `machine_${++machineCount}`, run, ...fileVerbs(exec, events, opts.user), on: events.on, stats: statsReader(exec) }
}
