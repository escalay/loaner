/**
 * One Docker engine's machines: each a container. A machine has no network device that reaches anything (`none`); a
 * networked one gets its own socket from this engine's egress gateway (`egress/`), relayed to 127.0.0.1:3128 inside
 * and named by every proxy setting, so all it reaches goes through its policy. Snapshots and forks are
 * `docker commit`: files, not running processes. `driver.ts` spreads machines over several engines.
 */
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import type Docker from 'dockerode'
import type { Driver, Guest, RefusedFlow } from '../index.js'
import type { NetworkPolicy } from '../policy.js'
import { dockerGuest } from './guest.js'
import { distroOf, ensureGateway, ensureImage, ensureTemplate, IMAGES, type Distro, type Gateway } from './setup.js'

export const DISTROS = ['debian', 'alpine'] as const satisfies readonly Distro[]

export const CAPABILITIES = {
  runtime: 'container',
  fork: 'files',
  snapshots: 'files',
  liveNetwork: true,
  console: false,
  egress: 'proxy',
  diskQuota: true,
  templates: true,
  // Until the engines answer (`prepare`): containers run on the host's CPU
  arch: process.arch === 'arm64' ? 'aarch64' : 'x86_64',
  kernel: 'shared',
  // A container gets neither /dev/fuse nor CAP_SYS_ADMIN: wasm machines mount FUSE
  fuse: false,
} as const satisfies Driver['capabilities']

/** The proxy settings every tool reads; `NODE_USE_ENV_PROXY` makes Node's own fetch use them too. */
const PROXY_ENV = ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY'].map(
  (key) => `${key}=http://127.0.0.1:3128`,
)
const NO_PROXY_ENV = ['no_proxy=localhost,127.0.0.1,::1', 'NO_PROXY=localhost,127.0.0.1,::1', 'NODE_USE_ENV_PROXY=1']
const PRUNE_AFTER_MS = 30_000

export interface EngineOptions {
  docker: Docker
  /** The API this driver works for (its state folder's ID): it claims the namespace on each engine. */
  instance?: string
  /** Prefixes every container, volume and label this driver makes, so two APIs can share an engine. */
  namespace?: string
  /** A container runtime for machines, e.g. `runsc` (gVisor) for a stronger wall than plain namespaces. */
  runtime?: string
}

const random = () => randomBytes(8).toString('hex')

export const engineDriver = ({ docker, namespace = 'loaner', runtime, instance }: EngineOptions): Driver => {
  const guestLabel = `${namespace}.guest`
  const listeners = new Map<string, (flow: RefusedFlow) => void>()
  const containers = new WeakMap<Guest, Docker.Container>()
  /** Every guest this driver made or adopted: a sweep never touches them, whenever it runs. */
  const ours = new Set<string>()
  /** A sweep under way: a boot waits for it, so the sweep can't take a policy written after it looked. */
  let sweeping: Promise<void> = Promise.resolve()
  let stopped = false
  let pruning: NodeJS.Timeout | undefined

  /** Runs a shell command in the gateway (with `input` on its stdin) and waits for it to end. */
  const inGateway = async (gateway: Gateway, args: string[], input?: string) => {
    const exec = await gateway.container.exec({
      Cmd: ['sh', '-c', ...args],
      AttachStdin: input !== undefined,
      AttachStdout: true,
      AttachStderr: true,
    })
    const stream = await exec.start({ hijack: true, stdin: input !== undefined })
    stream.resume()
    if (input !== undefined) stream.end(input)
    await new Promise((resolve) => {
      stream.once('end', resolve)
      stream.once('close', resolve)
    })
  }

  /** Writes a machine's policy where the gateway reads it; the gateway opens or closes its socket to match. */
  const writePolicy = (gateway: Gateway, id: string, policy: NetworkPolicy | null) =>
    policy
      ? inGateway(
          gateway,
          [
            'mkdir -p /sockets/"$0" && cat > /policies/"$0".json.tmp && mv /policies/"$0".json.tmp /policies/"$0".json',
            id,
          ],
          JSON.stringify(policy),
        )
      : inGateway(gateway, ['rm -f /policies/"$0".json', id])

  /**
   * Follows the gateway's log for refusals for as long as the driver runs, picking up where it left off when the
   * stream breaks (the gateway restarted, the engine blinked). Resolves once the first stream is attached, so no
   * refusal of the first machine is missed.
   */
  const followDenials = async (gateway: Gateway) => {
    let since = Math.floor(Date.now() / 1000) - 1
    const attach = async () => {
      const stream = (await gateway.container.logs({
        follow: true,
        stdout: true,
        stderr: false,
        since,
      })) as unknown as NodeJS.ReadableStream
      const lines = new PassThrough()
      docker.modem.demuxStream(stream, lines, new PassThrough())
      stream.on('end', () => lines.end())
      stream.on('error', () => lines.end())
      return createInterface({ input: lines })
    }
    const read = async (lines: ReturnType<typeof createInterface>) => {
      for await (const line of lines) {
        since = Math.floor(Date.now() / 1000) - 1
        try {
          const event = JSON.parse(line) as { denied?: string } & RefusedFlow
          if (event.denied)
            listeners.get(event.denied)?.({ host: event.host, port: event.port, kind: event.kind, why: event.why })
        } catch {
          // not one of its JSON lines
        }
      }
    }
    const first = await attach()
    void (async () => {
      let lines: ReturnType<typeof createInterface> | undefined = first
      while (!stopped) {
        try {
          await read(lines ?? (await attach()))
        } catch {
          // followed again below
        }
        lines = undefined
        if (!stopped) await new Promise((resolve) => setTimeout(resolve, 1_000))
      }
    })()
  }

  /** One build at a time per engine: parallel builds sharing a layer race in containerd's content store. */
  let building: Promise<unknown> = Promise.resolve()
  const oneBuild = <T>(work: () => Promise<T>) => {
    const run = building.then(work, work)
    building = run.catch(() => undefined)
    return run
  }

  /** Each distro's image, built on first use; one that fails to build fails only its own machines. */
  const images = new Map<Distro, Promise<string>>()
  const imageOf = (distro: Distro) => {
    if (!images.has(distro))
      images.set(
        distro,
        oneBuild(() => ensureImage(docker, IMAGES[distro])).catch((error: Error) => {
          images.delete(distro)
          throw error
        }),
      )
    return images.get(distro)!
  }

  /** The gateway, built and running, with its refusals followed. */
  let setup: Promise<Gateway> | undefined
  const ready = () =>
    (setup ??= (async () => {
      const gateway = await ensureGateway(
        docker,
        namespace,
        await oneBuild(() => ensureImage(docker, IMAGES.egress)),
        instance,
      )
      await followDenials(gateway)
      return gateway
    })().catch((error) => {
      setup = undefined
      throw error
    }))

  const pruneSoon = () => {
    clearTimeout(pruning)
    pruning = setTimeout(
      () =>
        void docker
          .pruneImages({ filters: { dangling: ['true'], label: [`${namespace}.snapshot`] } })
          .catch(() => undefined),
      PRUNE_AFTER_MS,
    )
    pruning.unref()
  }

  /** Waits until a guest's init is done and, with a network, its relay listens, so its first command finds both. */
  const handOver = async (guest: Guest, networked: boolean) => {
    const wait = networked
      ? '[ -e /run/machine/ready ] && (exec 3<>/dev/tcp/127.0.0.1/3128) 2>/dev/null'
      : '[ -e /run/machine/ready ]'
    const waited = await guest.exec('bash', [
      '-c',
      `for i in $(seq 1200); do ${wait} && exit 0; sleep 0.025; done; exit 1`,
    ])
    if (waited.exitCode !== 0) {
      guest.stop()
      throw new Error('the container started but its init never finished')
    }
  }

  /** A started container as a guest: its handle, its live network rules, and its policy gone with it. */
  const guestFor = (gateway: Gateway, container: Docker.Container, id: string, networked: boolean): Guest => {
    const forget = async () => {
      listeners.delete(id)
      if (networked) await writePolicy(gateway, id, null).catch(() => undefined)
    }
    const guest = dockerGuest(docker, container, async () => {
      await container.remove({ force: true }).catch(() => undefined)
      await forget()
      pruneSoon()
    })
    void guest.exited.then(() => forget())
    containers.set(guest, container)
    return Object.assign(guest, {
      handle: id,
      setNetwork: (policy: NetworkPolicy) => writePolicy(gateway, id, policy),
      // Swap stays twice the memory, as Docker sets it at create
      setMemory: async (memoryMiB: number) =>
        void (await container.update({ Memory: memoryMiB * 1024 * 1024, MemorySwap: memoryMiB * 2 * 1024 * 1024 })),
    })
  }

  return {
    name: 'docker',
    capabilities: CAPABILITIES,
    distros: DISTROS,
    prepare: async () => {
      await Promise.all([ready(), ...DISTROS.map((distro) => imageOf(distro))])
    },
    template: async (source) => ({
      distro: await distroOf(docker, await oneBuild(() => ensureTemplate(docker, source))),
    }),
    boot: async ({ distro, memoryMiB, cpus, snapshot, network, onDenied, template }) => {
      const gateway = await ready()
      const saved = snapshot ? (JSON.parse(new TextDecoder().decode(snapshot)) as { image: string }) : undefined
      const image =
        saved?.image ?? (template ? await ensureTemplate(docker, template) : await imageOf(distro as Distro))
      await sweeping.catch(() => undefined)
      const id = random()
      ours.add(id)
      const networked = network.mode !== 'off'
      if (networked) {
        await writePolicy(gateway, id, network)
        if (onDenied) listeners.set(id, onDenied)
      }
      let container: Docker.Container | undefined
      try {
        container = await docker.createContainer({
          name: `${namespace}-${id}`,
          Image: image,
          Hostname: 'machine',
          Labels: { [guestLabel]: id },
          Env: networked ? [...PROXY_ENV, ...NO_PROXY_ENV] : [],
          HostConfig: {
            NetworkMode: 'none',
            Memory: memoryMiB * 1024 * 1024,
            NanoCpus: cpus * 1e9,
            PidsLimit: 4096,
            // Lets root inside see every process's sockets (list_ports) and lets strace and gdb work
            CapAdd: ['SYS_PTRACE'],
            Init: false,
            ...(runtime ? { Runtime: runtime } : {}),
            Mounts: networked
              ? [
                  {
                    Type: 'volume',
                    Source: gateway.socketsVolume,
                    Target: '/run/egress',
                    ReadOnly: true,
                    VolumeOptions: { Subpath: id } as never,
                  },
                ]
              : [],
          },
        })
        await container.start()
      } catch (error) {
        // Nothing of it stays: the container, if one was made, and its policy
        await container?.remove({ force: true }).catch(() => undefined)
        listeners.delete(id)
        if (networked) await writePolicy(gateway, id, null).catch(() => undefined)
        throw error
      }
      const guest = guestFor(gateway, container, id, networked)
      await handOver(guest, networked)
      return guest
    },
    adopt: async (handle, { network, onDenied }) => {
      const gateway = await ready()
      const container = docker.getContainer(`${namespace}-${handle}`)
      const found = await container.inspect().catch(() => undefined)
      if (!found || found.Config.Labels?.[guestLabel] !== handle) return undefined
      ours.add(handle)
      const networked = network.mode !== 'off'
      if (networked) {
        await writePolicy(gateway, handle, network)
        if (onDenied) listeners.set(handle, onDenied)
      }
      // Its engine restarted (the box did): it starts again with its files, its processes gone
      const stopped = !found.State.Running
      if (
        stopped &&
        !(await container.start().then(
          () => true,
          () => false,
        ))
      )
        return undefined
      const guest = guestFor(gateway, container, handle, networked)
      if (stopped) await handOver(guest, networked)
      return guest
    },
    usage: async () => {
      const running = await docker.listContainers({ size: true, filters: { label: [guestLabel] } })
      return Object.fromEntries(
        running.map((one) => [one.Labels[guestLabel] ?? '', (one as { SizeRw?: number }).SizeRw ?? 0]),
      )
    },
    sweep: async (keep) => {
      sweeping = (async () => {
        const gateway = await ready()
        const kept = new Set([...keep, ...ours])
        const leftovers = await docker.listContainers({ all: true, filters: { label: [guestLabel] } })
        await Promise.all(
          leftovers
            .filter((one) => !kept.has(one.Labels[guestLabel] ?? ''))
            .map((one) =>
              docker
                .getContainer(one.Id)
                .remove({ force: true })
                .catch(() => undefined),
            ),
        )
        await inGateway(gateway, [
          'cd /policies && for f in *.json; do case " $0 " in *" ${f%.json} "*) ;; *) rm -f "$f" ;; esac; done',
          [...kept].join(' '),
        ])
        pruneSoon()
      })()
      await sweeping
    },
    save: async (guest) => {
      const container = containers.get(guest)
      if (!container) throw new Error('not a machine this driver made')
      const tag = random()
      const result = (await container.commit({
        repo: `${namespace}-snapshot`,
        tag,
        pause: true,
        changes: `LABEL ${namespace}.snapshot=1`,
      })) as { Id: string }
      return new TextEncoder().encode(JSON.stringify({ image: `${namespace}-snapshot:${tag}`, id: result.Id }))
    },
    discard: async (bytes) => {
      const { image } = JSON.parse(new TextDecoder().decode(bytes)) as { image: string }
      // Untagged now; its layers go once no machine runs from it
      await docker
        .getImage(image)
        .remove({ force: true })
        .catch(() => undefined)
      pruneSoon()
    },
    stop: async () => {
      stopped = true
      clearTimeout(pruning)
    },
  }
}
