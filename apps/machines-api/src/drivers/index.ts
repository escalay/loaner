/**
 * The seam between the product and the compute under it. A `Driver` boots and saves machines; a `Guest` is one
 * running machine. Features use only these types; each folder beside this file is one driver (`unkernel/`).
 */
import type { NetworkPolicy } from './policy.js'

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
  /** New network rules for a running guest, from its next connection. Absent where the driver can't change them live. */
  setNetwork?(policy: NetworkPolicy): void
  stop(): void
}

export type FlowKind = 'tcp' | 'udp'

/** A connection the guest's network policy refused. */
export interface RefusedFlow {
  host: string
  port: number
  kind: FlowKind
  why: string
}

export interface BootSpec {
  distro: string
  memoryMiB: number
  cpus: number
  /** A saved machine to resume instead of booting (`Driver.save`). */
  snapshot?: Uint8Array
  /** What the guest may reach: `off` boots it with no network device; the driver enforces the rest its own way. */
  network: NetworkPolicy
  /** Hears each connection the policy refused (inside the guest it looks like a reset). */
  onDenied?: (flow: RefusedFlow) => void
}

export const RUNTIMES = ['wasm', 'container', 'vm'] as const
export type Runtime = (typeof RUNTIMES)[number]

/** What a driver's guests can do, so the API can say so on each machine and refuse what one can't. */
export interface Capabilities {
  /** What a guest is: Linux compiled to wasm, a container, or a VM. */
  runtime: Runtime
  /** What a fork copies: running memory (processes go on), files only, or nothing (no fork). */
  fork: 'memory' | 'files' | 'none'
  /** What a snapshot keeps, the same three ways. */
  snapshots: 'memory' | 'files' | 'none'
  /** Whether `Guest.setNetwork` changes a running guest's rules. */
  liveNetwork: boolean
  /** Whether `Guest.onOutput` hears a console (boot and kernel messages). */
  console: boolean
}

export interface Driver {
  /** The driver's own name (`unkernel`), never shown to callers; they see `capabilities.runtime`. */
  readonly name: string
  readonly capabilities: Capabilities
  readonly distros: readonly string[]
  boot(spec: BootSpec): Promise<Guest>
  /** The running machine as bytes another `boot` can resume, any number of times (absent: no snapshots or forks). */
  save?(guest: Guest): Promise<Uint8Array>
  /** Ends what the driver runs beside its guests (unkernel: its Wisp server). */
  stop(): Promise<void>
}
