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
  /** What `Driver.adopt` finds this guest by after the API restarts (drivers whose guests outlive the API process). */
  readonly handle?: string
  /** New network rules for a running guest, from its next connection. Absent where the driver can't change them live. */
  setNetwork?(policy: NetworkPolicy): void | Promise<void>
  /** A new memory limit for a running guest. Absent where the driver can't change it live (a wasm kernel's is fixed). */
  setMemory?(memoryMiB: number): Promise<void>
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
  /** Start from this template rather than the distro's own image (drivers with `capabilities.templates`). */
  template?: TemplateSource
}

/** Where a `proxy`-egress guest's proxy listens inside it: the driver's own plumbing, not the caller's server. */
export const GUEST_PROXY = { address: '127.0.0.1', port: 3128 } as const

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
  /**
   * How a guest reaches out: `packets` (any TCP and UDP, DNS included) or `proxy` (only programs that use the HTTP
   * proxy in its environment: curl, apt, pip, npm, git, Node's fetch; raw sockets and DNS lookups don't get out).
   */
  egress: 'packets' | 'proxy'
  /** Whether a machine's disk use is known (`Driver.usage`), so its `diskMiB` holds: past it, it is stopped. */
  diskQuota: boolean
  /** Whether machines can start from a template: an image or a Dockerfile (`Driver.template`). */
  templates: boolean
  /** The CPU architecture programs in a guest are built for (`uname -m`): `x86_64`, `aarch64`, or `mixed` engines. */
  arch: string
  /** `own`: each guest runs its own Linux kernel; `shared`: guests share their host's (containers). */
  kernel: 'own' | 'shared'
  /** Whether a guest can mount FUSE filesystems (`/dev/fuse`, fusermount) without extra rights. */
  fuse: boolean
}

/** What a template is made from: an image to start from, or a Dockerfile (FROM, RUN, ENV: no files to COPY). */
export interface TemplateSource {
  image?: string
  dockerfile?: string
  /** The memory its machines run with, where a runtime keeps it in the template (wasm: a template is a snapshot). */
  memoryMiB?: number
}

export interface Driver {
  /** The driver's own name (`unkernel`), never shown to callers; they see `capabilities.runtime`. */
  readonly name: string
  readonly capabilities: Capabilities
  readonly distros: readonly string[]
  boot(spec: BootSpec): Promise<Guest>
  /** The running machine as bytes another `boot` can resume, any number of times (absent: no snapshots or forks). */
  save?(guest: Guest): Promise<Uint8Array>
  /**
   * A guest still running from before the API restarted, found by its `handle`, with its network as it was: or
   * nothing, when it is gone. Drivers whose guests live in the API process (unkernel) have no `adopt`.
   */
  adopt?(handle: string, spec: Pick<BootSpec, 'network' | 'onDenied'>): Promise<Guest | undefined>
  /** Ends what an earlier run of the API left that nobody adopted (every guest but `keep`'s handles). */
  sweep?(keep: string[]): Promise<void>
  /** Builds a template ahead of its first machine, and says which distro its machines run. */
  template?(source: TemplateSource): Promise<{ distro: string }>
  /** How many bytes each running guest has written to its disk, by handle (drivers that can tell). */
  usage?(): Promise<Record<string, number>>
  /** Gets ready for the first machine ahead of time (docker: builds its images, starts its gateway). */
  prepare?(): Promise<void>
  /** Lets go of what `save` kept, once nothing will boot from those bytes again (docker: its committed image). */
  discard?(saved: Uint8Array): Promise<void>
  /** Ends what the driver runs beside its guests (unkernel: its Wisp server). */
  stop(): Promise<void>
}
