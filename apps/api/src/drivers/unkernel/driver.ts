/**
 * The unkernel driver: each machine is a Linux kernel compiled to wasm, in a worker thread of this process. Every
 * flow a networked guest opens goes through this driver's own Wisp server (127.0.0.1, one random path per boot),
 * which applies the guest's policy. A template is a snapshot: its distro booted, its RUN lines run, saved to `templatesDir`.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createKernel, decodeSnapshot, encodeSnapshot, fetchDistro } from 'unkernel/node'
import type { BootSpec, Driver, Guest, RefusedFlow, TemplateSource } from '../index.js'
import { decide, DEFAULT_NETWORK, type NetworkPolicy } from '../policy.js'
import { recipeOf } from './recipe.js'
import { startWispServer, type WispServer } from './wisp.js'

/** The memory a template's machines get unless it names one: a wasm machine's disk lives in its memory. */
const TEMPLATE_MEMORY_MIB = 2048

/** The distros a machine can run, each image fetched (and checked) once, on first use. */
export const DISTROS = ['debian', 'alpine'] as const

const random = () => randomBytes(12).toString('hex')

/** Waits for a guest to answer an exec: its user space is up. */
const ready = async (guest: Guest) => {
  for (let attempt = 0; ; attempt++) {
    try {
      await guest.exec('true')
      return
    } catch (error) {
      if (attempt >= 120) throw error
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
}

/** The distro images have no /etc/mtab, so fusermount warns on every mount; snapshots and templates keep the link. */
const addMtab = async (guest: Guest) => {
  await ready(guest)
  await guest.exec('/bin/sh', ['-c', '[ -e /etc/mtab ] || ln -s /proc/self/mounts /etc/mtab'], { user: 'root' })
}

/** Where a template keeps its ENV inside the machine, so its machines and every copy of them carry it. */
const ENV_FILE = '/etc/loaner/env.json'

/**
 * A restored guest whose every program sees the ENV its template saved, as a container's image ENV does. The file is
 * read on the first call that finds the guest up, and a guest without one runs as it is.
 */
const withSavedEnv = (guest: Guest): Guest => {
  const exec = guest.exec.bind(guest) as (file: string, args?: string[], opts?: object) => Promise<never>
  const spawn = guest.spawn.bind(guest)
  let saved: Promise<Record<string, string>> | undefined
  const load = () =>
    (saved ??= (exec('cat', [ENV_FILE]) as Promise<{ exitCode: number; stdout: string }>).then(
      (read) => (read.exitCode === 0 ? (JSON.parse(read.stdout) as Record<string, string>) : {}),
      () => {
        saved = undefined
        return {}
      },
    ))
  return Object.assign(guest, {
    exec: async (file: string, args: string[] = [], opts?: object) => {
      const pairs = Object.entries(await load()).map(([name, value]) => `${name}=${value}`)
      return pairs.length ? exec('env', [...pairs, file, ...args], opts) : exec(file, args, opts)
    },
    spawn: async (file: string, args: string[], opts: Parameters<Guest['spawn']>[2]) =>
      spawn(file, args, { ...opts, env: { ...(await load()), ...opts.env } }),
  }) as Guest
}

export const unkernelDriver = ({ templatesDir }: { templatesDir?: string } = {}): Driver => {
  const templates = templatesDir ?? mkdtempSync(join(tmpdir(), 'loaner-wasm-templates-'))
  mkdirSync(templates, { recursive: true })
  /** Where a template's snapshot is kept: named by what it is made from and its memory. */
  const snapshotOf = (source: TemplateSource) =>
    join(
      templates,
      `${createHash('sha256')
        .update(JSON.stringify([source.image, source.dockerfile, source.memoryMiB]))
        .digest('hex')
        .slice(0, 16)}.snapshot`,
    )
  const images = new Map<string, Promise<string>>()
  /** A distro's image, fetched with three tries; a fetch that still fails is forgotten, so the next boot tries again. */
  const imageOf = (distro: string) => {
    if (!images.has(distro)) {
      const fetching = (async () => {
        for (let attempt = 1; ; attempt++) {
          try {
            return await fetchDistro(distro)
          } catch (error) {
            if (attempt === 3) throw error
            await new Promise((resolve) => setTimeout(resolve, 2_000 * attempt))
          }
        }
      })()
      // Kept failing: forgotten, and never an unhandled rejection while nobody waits on it
      fetching.catch(() => images.delete(distro))
      images.set(distro, fetching)
    }
    return images.get(distro)!
  }
  const paths = new Map<string, { policy: NetworkPolicy; token: string; onDenied?: (flow: RefusedFlow) => void }>()
  let wisp: Promise<WispServer> | undefined
  const wispOf = () =>
    (wisp ??= startWispServer({
      authorize: (path, token) => paths.get(path)?.token === token,
      decide: (path, flow) => {
        const guest = paths.get(path)
        return guest
          ? decide(guest.policy, flow.host, flow.port, flow.addresses)
          : { allow: false, why: 'the machine is gone' }
      },
      onDenied: (path, flow) => paths.get(path)?.onDenied?.(flow),
    }))

  /** Boots a guest of a distro, or restores a snapshot, on the network its policy allows. */
  const boot = async ({ distro, memoryMiB, cpus, snapshot, network, onDenied }: BootSpec): Promise<Guest> => {
    const path = random()
    const token = random()
    if (network.mode !== 'off') paths.set(path, { policy: network, token, onDenied })
    try {
      const guest = (await createKernel({
        worker: true,
        distro: await imageOf(distro),
        memoryMiB,
        cpus,
        ...(network.mode === 'off'
          ? {}
          : { net: { kind: 'net', backend: { kind: 'wisp', servers: [(await wispOf()).url(path, token)] } } }),
        // The kernel keeps its options for the guest's life: hand the decoded memory over, and decode from a plain
        // view so the saved input is a copy, not a view that keeps the whole file
        ...(snapshot
          ? {
              restore: decodeSnapshot(new Uint8Array(snapshot.buffer, snapshot.byteOffset, snapshot.byteLength)),
              transferRestore: true,
            }
          : {}),
      })) as unknown as Guest
      void guest.exited.then(() => paths.delete(path))
      if (!snapshot) addMtab(guest).catch(() => undefined)
      return Object.assign(guest, {
        setNetwork: (policy: NetworkPolicy) => {
          const open = paths.get(path)
          if (open) open.policy = policy
        },
      })
    } catch (error) {
      paths.delete(path)
      throw error
    }
  }
  const save = async (guest: Guest) =>
    encodeSnapshot(await (guest as unknown as { snapshot(o: object): Promise<never> }).snapshot({}))

  return {
    name: 'unkernel',
    capabilities: {
      runtime: 'wasm',
      fork: 'memory',
      snapshots: 'memory',
      liveNetwork: true,
      console: true,
      egress: 'packets',
      diskQuota: false,
      templates: true,
      // unkernel emulates an aarch64 CPU whatever the host is
      arch: 'aarch64',
      kernel: 'own',
      fuse: true,
    },
    distros: DISTROS,
    boot: async (spec) => {
      if (spec.snapshot) return withSavedEnv(await boot(spec))
      if (!spec.template) return boot(spec)
      const file = snapshotOf(spec.template)
      if (!existsSync(file)) throw new Error('its template is not built on this server: make the template again')
      return withSavedEnv(await boot({ ...spec, distro: recipeOf(spec.template).distro, snapshot: readFileSync(file) }))
    },
    /** Boots its distro, runs its RUN lines as root, and keeps the machine as a snapshot its machines start from. */
    template: async (source) => {
      const { distro, run, env } = recipeOf(source)
      const file = snapshotOf(source)
      if (existsSync(file)) return { distro }
      const guest = await boot({
        distro,
        memoryMiB: source.memoryMiB ?? TEMPLATE_MEMORY_MIB,
        cpus: 1,
        network: DEFAULT_NETWORK,
      })
      try {
        await ready(guest)
        const exports = Object.entries(env)
          .map(([name, value]) => `export ${name}='${value.replaceAll("'", "'\\''")}'`)
          .join('; ')
        for (const line of run) {
          const result = await guest.exec('/bin/sh', ['-c', `set -e; ${exports ? `${exports}; ` : ''}${line}`], {
            user: 'root',
          })
          if (result.exitCode !== 0)
            throw new Error(
              `RUN ${line}\nexited ${result.exitCode}: ${`${result.stdout}${result.stderr}`.trim().split('\n').slice(-12).join('\n')}`,
            )
        }
        const saved = await guest.exec('/bin/sh', ['-c', `mkdir -p /etc/loaner && cat > ${ENV_FILE}`], {
          user: 'root',
          input: JSON.stringify(env),
        })
        if (saved.exitCode !== 0) throw new Error(`keeping its ENV failed: ${saved.stderr}`)
        const bytes = await save(guest)
        writeFileSync(`${file}.part`, bytes)
        renameSync(`${file}.part`, file)
        return { distro }
      } finally {
        guest.stop()
      }
    },
    save,
    stop: async () => {
      paths.clear()
      ;(await wisp)?.close()
      wisp = undefined
    },
  }
}
