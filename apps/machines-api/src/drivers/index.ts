/**
 * The seam between the product and the compute under it. A `Driver` boots and saves machines; a `Guest` is one
 * running machine. Features use only these types; each folder beside this file is one driver (`unkernel/`).
 */
export type ProcessEnd =
  | { type: 'exit'; code: number }
  | { type: 'signal'; signal: number }
  | { type: 'closed' }
  | { type: 'lost' }

/** A program running in a machine on pipes (`spawn(..., { pty: false })`). Its output must be read, or it stalls. */
export interface Subprocess {
  readonly pid: number
  readonly stdin: WritableStream<Uint8Array>
  readonly stdout: ReadableStream<Uint8Array>
  readonly stderr: ReadableStream<Uint8Array>
  readonly ended: Promise<ProcessEnd>
}

export interface ExecResult<Out> {
  stdout: Out
  stderr: Out
  exitCode: number | null
}

export interface Guest {
  exec(
    file: string,
    args?: string[],
    opts?: { input?: string | Uint8Array; user?: string },
  ): Promise<ExecResult<string>>
  exec(
    file: string,
    args: string[],
    opts: { input?: string | Uint8Array; user?: string; encoding: 'buffer' },
  ): Promise<ExecResult<Uint8Array>>
  spawn(
    file: string,
    args: string[],
    opts: { pty: false; cwd?: string; env?: Record<string, string>; user?: string },
  ): Promise<Subprocess>
  fetch(url: string, init?: RequestInit): Promise<Response>
  /** A TCP connection to `port` on the guest's 127.0.0.1; rejects at once (ECONNREFUSED) when nothing listens. */
  connect(port: number, opts?: { timeout?: number; signal?: AbortSignal }): Promise<{ close(): Promise<void> }>
  readonly exited: Promise<{ kind: string; reason?: string }>
  /** Everything the machine's console prints: the boot, kernel messages, the console's shell. */
  onOutput(listener: (bytes: Uint8Array) => void): unknown
  stop(): void
}

export interface BootSpec {
  distro: string
  memoryMiB: number
  cpus: number
  /** A saved machine to resume instead of booting (`Driver.save`). */
  snapshot?: Uint8Array
  /** No network device, or every flow through the API's Wisp server (default: the host's network, unfiltered). */
  net?: { kind: 'off' } | { kind: 'wisp'; url: string }
}

export interface Driver {
  readonly distros: readonly string[]
  boot(spec: BootSpec): Promise<Guest>
  /** The running machine as bytes another `boot` can resume, any number of times. */
  save(guest: Guest): Promise<Uint8Array>
}
