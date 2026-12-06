/**
 * The commands running right now. Each is a process on a machine (`/bin/sh -c`, stderr merged into stdout, in its own
 * process group) whose output is always being read into a log, so the program never stalls and every byte can be
 * read later from any offset. However a command ends (it exits, times out, is signalled, its machine goes, or the
 * server restarts), it goes through `finish` once: the record is written, the log is closed, and every waiter wakes.
 */
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { newId, ProblemError } from '../../kit/index.js'
import type { Guest, ProcessEnd, Subprocess } from '../../drivers/index.js'
import type { MachinePool } from '../machines/pool.js'
import { createLog, storedLog, type Log } from '../../kit/streams/index.js'
import { nodeLogFile, nodeLogFileReader } from '../../kit/streams/node-file.js'
import type { CommandsRepo } from './repo.js'
import type { CommandRow, CommandState } from './schema.js'

export const SIGNALS = ['INT', 'TERM', 'KILL', 'HUP'] as const
export type SignalName = (typeof SIGNALS)[number]
const SIGNAL_NAMES: Record<number, string> = {
  1: 'HUP',
  2: 'INT',
  9: 'KILL',
  15: 'TERM',
  6: 'ABRT',
  11: 'SEGV',
  13: 'PIPE',
}

/** How long a timed-out or TERMed command gets to exit before it is KILLed. */
const KILL_GRACE_MS = 5_000

export interface StartInput {
  cmd: string
  cwd?: string
  env?: Record<string, string>
  /** Text written to its stdin, which then closes (unless `interactive`). */
  stdin?: string
  /** Keep stdin open for `input` calls (a program that asks questions). */
  interactive?: boolean
  /** Seconds before it is stopped; 0 runs until it ends on its own (a server). */
  timeoutSeconds: number
}

interface Running {
  row: CommandRow
  guest: Guest
  process?: Subprocess
  log: Log
  closeFile: () => void
  stdin?: WritableStreamDefaultWriter<Uint8Array>
  /** Set when the end is ours (a timeout, a signal), so the process's own end reads as that. */
  forced?: { state: CommandState; reason: string }
  timers: ReturnType<typeof setTimeout>[]
  done: Promise<void>
  resolveDone: () => void
}

/** The rest of a `~/…` path, single-quoted for the shell (empty for `~` itself). */
const quoteRest = (rest: string) => (rest ? `'${rest.replaceAll("'", `'\\''`)}'` : '')

export const createRunner = ({ repo, pool, logsDir }: { repo: CommandsRepo; pool: MachinePool; logsDir: string }) => {
  mkdirSync(logsDir, { recursive: true })
  const running = new Map<string, Running>()
  const now = () => new Date().toISOString()
  const logPath = (id: string) => join(logsDir, `${id}.log`)

  const finish = async (
    id: string,
    state: CommandState,
    {
      exitCode = null,
      signal = null,
      reason = null,
    }: { exitCode?: number | null; signal?: string | null; reason?: string | null } = {},
  ) => {
    const entry = running.get(id)
    if (!entry) return
    running.delete(id)
    for (const timer of entry.timers) clearTimeout(timer)
    if (!entry.log.ended) entry.log.end()
    entry.closeFile()
    await entry.stdin?.close().catch(() => undefined)
    const change = { state, exitCode, signal, endReason: reason, endedAt: now(), outputBytes: entry.log.size }
    Object.assign(entry.row, change)
    await repo.update(id, change)
    entry.resolveDone()
    await pool.events.emit('command.ended', {
      subject: id,
      scope: entry.row.machineId,
      owner: entry.row.owner,
      data: { machineId: entry.row.machineId, state, exitCode, signal, endReason: reason },
    })
  }

  /** Reads the merged output into the log until it closes; the guest never waits on us. */
  const drain = async (entry: Running, process: Subprocess) => {
    void process.stderr.cancel().catch(() => undefined)
    try {
      for await (const chunk of process.stdout) if (!entry.log.ended) entry.log.append(chunk)
    } catch {
      // The stream broke with its machine: the end is recorded by whoever ended it
    }
  }

  const endOf = (entry: Running, end: ProcessEnd) => {
    if (entry.forced)
      return {
        state: entry.forced.state,
        reason: entry.forced.reason,
        ...(end.type === 'signal' ? { signal: SIGNAL_NAMES[end.signal] ?? String(end.signal) } : {}),
      }
    if (end.type === 'exit') return { state: 'exited' as const, exitCode: end.code }
    if (end.type === 'signal')
      return {
        state: 'killed' as const,
        signal: SIGNAL_NAMES[end.signal] ?? String(end.signal),
        reason: 'a signal from inside the machine stopped it',
      }
    return { state: 'lost' as const, reason: 'the machine stopped answering for it' }
  }

  /** Sends a signal to the command's whole process group, so a pipeline or a server's children stop too. */
  const signalGroup = async (entry: Running, signal: SignalName) => {
    if (!entry.process) return
    await entry.guest
      .exec('kill', [`-${signal}`, '--', `-${entry.process.pid}`], { user: 'root' })
      .catch(() => undefined)
  }

  const stopWith = (entry: Running, state: 'killed' | 'timed_out', reason: string, signal: SignalName) => {
    entry.forced ??= { state, reason }
    // Its grace starts once the signal is delivered: on a busy box the kill itself can take seconds
    void signalGroup(entry, signal).then(() => {
      if (signal !== 'KILL' && running.has(entry.row.id))
        entry.timers.push(setTimeout(() => void signalGroup(entry, 'KILL'), KILL_GRACE_MS))
    })
  }

  const start = async (machineId: string, input: StartInput): Promise<CommandRow> => {
    const guest = await pool.guestOf(machineId)
    const owner = (await pool.row(machineId))?.owner ?? null
    const id = newId('cmd')
    const row: CommandRow = {
      id,
      machineId,
      cmd: input.cmd,
      cwd: input.cwd ?? null,
      state: 'running',
      exitCode: null,
      signal: null,
      interactive: Boolean(input.interactive),
      timeoutSeconds: input.timeoutSeconds,
      outputBytes: 0,
      startedAt: now(),
      endedAt: null,
      endReason: null,
      owner,
    }
    await repo.insert(row)
    await pool.events.emit('command.started', {
      subject: id,
      scope: machineId,
      owner,
      data: { machineId, cmd: input.cmd },
    })
    const file = nodeLogFile(logPath(id))
    let resolveDone!: () => void
    const done = new Promise<void>((resolve) => (resolveDone = resolve))
    const entry: Running = {
      row,
      guest,
      log: createLog({ file }),
      closeFile: file.close,
      timers: [],
      done,
      resolveDone,
    }
    running.set(id, entry)
    // ~ in cwd means the home folder, as in file paths: the shell goes there, since the spawn itself can't expand it
    const home = input.cwd === '~' || input.cwd?.startsWith('~/')
    const cd = !input.cwd ? 'cd ~ 2>/dev/null\n' : home ? `cd "$HOME"${quoteRest(input.cwd.slice(1))} || exit 1\n` : ''
    const script = `exec 2>&1\n${cd}${input.cmd}`
    try {
      entry.process = await guest.spawn('/bin/sh', ['-c', script], {
        pty: false,
        ...(input.cwd && !home ? { cwd: input.cwd } : {}),
        ...(input.env ? { env: input.env } : {}),
      })
    } catch (error) {
      await finish(id, 'not_started', { reason: `it could not start: ${(error as Error).message}` })
      return row
    }
    const process = entry.process
    const drained = drain(entry, process)
    const writer = process.stdin.getWriter()
    if (input.stdin) await writer.write(new TextEncoder().encode(input.stdin)).catch(() => undefined)
    if (input.interactive) entry.stdin = writer
    else await writer.close().catch(() => undefined)
    if (input.timeoutSeconds > 0)
      entry.timers.push(
        setTimeout(
          () => stopWith(entry, 'timed_out', `it ran past its ${input.timeoutSeconds} s timeout`, 'TERM'),
          input.timeoutSeconds * 1000,
        ),
      )
    void process.ended.then(async (end) => {
      // Every byte it wrote is in the log before it is called done
      await Promise.race([drained, new Promise((resolve) => setTimeout(resolve, 2_000))])
      await finish(id, ...splitEnd(endOf(entry, end)))
    })
    return row
  }

  const splitEnd = ({ state, ...rest }: { state: CommandState; exitCode?: number; signal?: string; reason?: string }) =>
    [state, rest] as const

  /** Resolves when the command ends, or after `seconds`, whichever is first. */
  const waitEnd = async (id: string, seconds: number) => {
    const entry = running.get(id)
    if (!entry || seconds <= 0) return
    await Promise.race([entry.done, new Promise((resolve) => setTimeout(resolve, seconds * 1000))])
  }

  const live = (id: string) => running.get(id)

  const signal = async (id: string, name: SignalName) => {
    const entry = running.get(id)
    if (!entry)
      throw new ProblemError('conflict', { detail: `Command ${id} has already ended; there is nothing to signal.` })
    stopWith(entry, 'killed', `stopped with SIG${name}`, name)
  }

  const input = async (id: string, data: string, eof: boolean) => {
    const entry = running.get(id)
    if (!entry) throw new ProblemError('conflict', { detail: `Command ${id} has already ended; its stdin is closed.` })
    if (!entry.stdin)
      throw new ProblemError('conflict', {
        detail: `Command ${id} was not started with interactive: true, so its stdin closed when it started. Run it again with interactive: true, or pass the text as stdin.`,
      })
    if (data) await entry.stdin.write(new TextEncoder().encode(data))
    if (eof) {
      await entry.stdin.close().catch(() => undefined)
      entry.stdin = undefined
    }
  }

  /** The output of any command: live while it runs, from its file after it ended (also after a restart). */
  const logOf = (id: string): Log | undefined => {
    const entry = running.get(id)
    if (entry) return entry.log
    return existsSync(logPath(id)) ? storedLog(nodeLogFileReader(logPath(id))) : undefined
  }

  /** A machine is going (or went on its own): its commands end with its reason, before the poweroff kills them. */
  pool.events.on((event) => {
    if (event.type !== 'machine.stopping' && event.type !== 'machine.stopped') return
    const reason = String(event.data.endReason)
    for (const [id, entry] of running)
      if (entry.row.machineId === event.subject) void finish(id, 'lost', { reason: `its machine ended: ${reason}` })
  })

  /** A machine with a command running is in use, so it doesn't stop idle under a long build or a server. */
  pool.keepAliveWhile((machineId) => {
    for (const entry of running.values()) if (entry.row.machineId === machineId) return true
    return false
  })

  /** What a restart left marked running: its process died with the old server. */
  const recover = async () => {
    for (const row of await repo.running())
      await repo.update(row.id, { state: 'lost', endedAt: now(), endReason: 'the server restarted while it ran' })
  }

  return { start, waitEnd, live, signal, input, logOf, recover }
}

export type Runner = ReturnType<typeof createRunner>
