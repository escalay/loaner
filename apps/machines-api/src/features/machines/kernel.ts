/**
 * The slice of an unkernel machine this app uses, and the host that boots them. `unkernelHost()` is the real one:
 * each machine is a Linux kernel in a worker thread of this process, with the host's network.
 */
import { createKernel, decodeSnapshot, encodeSnapshot, fetchDistro } from 'unkernel/node'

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

export interface Kernel {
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
  /** A saved machine to resume instead of booting (`KernelHost.save`). */
  snapshot?: Uint8Array
  /** No network device, or every flow through the API's Wisp server (default: the host's network, unfiltered). */
  net?: { kind: 'off' } | { kind: 'wisp'; url: string }
}

export interface KernelHost {
  readonly distros: readonly string[]
  boot(spec: BootSpec): Promise<Kernel>
  /** The running machine as bytes another `boot` can resume, any number of times. */
  save(kernel: Kernel): Promise<Uint8Array>
}

/** The distros a machine can run, each image fetched (and checked) once, on first use. */
export const DISTROS = ['debian', 'alpine'] as const

export const unkernelHost = (): KernelHost => {
  const images = new Map<string, Promise<string>>()
  const imageOf = (distro: string) => {
    if (!images.has(distro)) images.set(distro, fetchDistro(distro))
    return images.get(distro)!
  }
  return {
    distros: DISTROS,
    boot: async ({ distro, memoryMiB, cpus, snapshot, net }) =>
      (await createKernel({
        worker: true,
        distro: await imageOf(distro),
        memoryMiB,
        cpus,
        ...(net?.kind === 'off'
          ? {}
          : {
              net: {
                kind: 'net',
                backend: net?.kind === 'wisp' ? { kind: 'wisp', servers: [net.url] } : { kind: 'direct' },
              },
            }),
        ...(snapshot ? { restore: decodeSnapshot(snapshot) } : {}),
      })) as unknown as Kernel,
    save: async (kernel) =>
      encodeSnapshot(await (kernel as unknown as { snapshot(o: object): Promise<never> }).snapshot({})),
  }
}
