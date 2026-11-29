import type { MachineStats } from './stats.js'

/** A Linux computer an agent can use, wherever it runs. */
export interface Machine {
  readonly id: string
  run(cmd: string, opts?: RunOptions): Promise<RunResult>
  readFile(path: string): Promise<string>
  writeFile(path: string, content: string): Promise<WriteResult>
  listDir(path: string): Promise<string>
  on(listener: (event: MachineEvent) => void): () => void
  /** CPU, memory, disk, network and the busiest processes right now. */
  stats(): Promise<MachineStats>
}

export interface RunOptions {
  timeoutMs?: number
}

export interface RunResult {
  runId: string
  output: string
  exitCode: number | null
  timedOut: boolean
}

export interface WriteResult {
  path: string
  bytes: number
}

/** What a UI renders; every adapter emits the same events. */
export type MachineEvent =
  | { type: 'run.start'; runId: string; cmd: string }
  | { type: 'run.end'; runId: string; exitCode: number | null; timedOut: boolean }
  | { type: 'file.write'; path: string; bytes: number }

/** The slice of the unkernel SDK's vm.exec() the adapters use. */
export type Exec = (
  file: string,
  args: string[],
  opts?: { input?: string; user?: string },
) => Promise<{ stdout: string; stderr: string; exitCode: number | null }>
