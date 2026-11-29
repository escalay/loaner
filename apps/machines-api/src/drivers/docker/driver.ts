/**
 * The docker driver: each machine is a container on a Docker engine (this box's, or any `DOCKER_HOST`). A machine has
 * no network device that reaches anything (`none`); a networked one gets its own socket from the egress gateway
 * (`egress/`), relayed to 127.0.0.1:3128 inside and named by every proxy setting, so all it reaches goes through its
 * policy. Snapshots and forks are `docker commit`: files, not running processes.
 */
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import Docker from 'dockerode'
import type { Driver, Guest, RefusedFlow } from '../index.js'
import type { NetworkPolicy } from '../policy.js'
import { dockerGuest } from './guest.js'
import { ensureGateway, ensureImage, IMAGES, type Distro, type Gateway } from './setup.js'

export const DISTROS = ['debian', 'alpine'] as const satisfies readonly Distro[]

/** The proxy settings every tool reads; `NODE_USE_ENV_PROXY` makes Node's own fetch use them too. */
const PROXY_ENV = ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY'].map(
  (key) => `${key}=http://127.0.0.1:3128`,
)
const NO_PROXY_ENV = ['no_proxy=localhost,127.0.0.1,::1', 'NO_PROXY=localhost,127.0.0.1,::1', 'NODE_USE_ENV_PROXY=1']
const PRUNE_AFTER_MS = 30_000

export interface DockerDriverOptions {
  /** The engine (default: `DOCKER_HOST`'s, or the local socket). */
  docker?: Docker
  /** Prefixes every container, volume and label this driver makes, so two APIs can share an engine. */
  namespace?: string
  /** A container runtime for machines, e.g. `runsc` (gVisor) for a stronger wall than plain namespaces. */
  runtime?: string
}

const random = () => randomBytes(8).toString('hex')

/** `unix:///var/run/docker.sock`, `tcp://host:2375` or `ssh://user@host` as dockerode's options. */
export const dockerFrom = (host: string | undefined) => {
  if (!host) return new Docker()
  const url = new URL(host)
  if (url.protocol === 'unix:') return new Docker({ socketPath: url.pathname })
  if (url.protocol === 'ssh:')
    return new Docker({
      protocol: 'ssh',
      host: url.hostname,
      port: Number(url.port || 22),
      username: url.username || undefined,
    })
  return new Docker({ protocol: 'http', host: url.hostname, port: Number(url.port || 2375) })
}

export const dockerDriver = ({
  docker = new Docker(),
  namespace = 'machines-api',
  runtime,
}: DockerDriverOptions = {}): Driver => {
  const guestLabel = `${namespace}.guest`
  const listeners = new Map<string, (flow: RefusedFlow) => void>()
  const containers = new WeakMap<Guest, Docker.Container>()
  let stopped = false
  let pruning: NodeJS.Timeout | undefined

  /** Writes a machine's policy where the gateway reads it; the gateway opens or closes its socket to match. */
  const writePolicy = async (gateway: Gateway, id: string, policy: NetworkPolicy | null) => {
    const script = policy
      ? 'mkdir -p /sockets/"$0" && cat > /policies/"$0".json.tmp && mv /policies/"$0".json.tmp /policies/"$0".json'
      : 'rm -f /policies/"$0".json'
    const exec = await gateway.container.exec({
      Cmd: ['sh', '-c', script, id],
      AttachStdin: Boolean(policy),
      AttachStdout: true,
      AttachStderr: true,
    })
    const stream = await exec.start({ hijack: true, stdin: Boolean(policy) })
    stream.resume()
    if (policy) stream.end(JSON.stringify(policy))
    await new Promise((resolve) => {
      stream.once('end', resolve)
      stream.once('close', resolve)
    })
  }

  /** Follows the gateway's log for refusals, from now on, for as long as the driver runs. */
  const followDenials = async (gateway: Gateway) => {
    while (!stopped) {
      try {
        const stream = (await gateway.container.logs({
          follow: true,
          stdout: true,
          stderr: false,
          since: Math.floor(Date.now() / 1000),
        })) as unknown as NodeJS.ReadableStream
        const lines = new PassThrough()
        docker.modem.demuxStream(stream, lines, new PassThrough())
        stream.on('end', () => lines.end())
        for await (const line of createInterface({ input: lines })) {
          try {
            const event = JSON.parse(line) as { denied?: string } & RefusedFlow
            if (event.denied)
              listeners.get(event.denied)?.({ host: event.host, port: event.port, kind: event.kind, why: event.why })
          } catch {
            // not one of its JSON lines
          }
        }
      } catch {
        // the gateway restarted or the engine blinked: follow it again
      }
      if (!stopped) await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
  }

  /** Each distro's image, built on first use; one that fails to build fails only its own machines. */
  const images = new Map<Distro, Promise<string>>()
  const imageOf = (distro: Distro) => {
    if (!images.has(distro))
      images.set(
        distro,
        ensureImage(docker, IMAGES[distro]).catch((error: Error) => {
          images.delete(distro)
          throw error
        }),
      )
    return images.get(distro)!
  }

  /** The gateway, and no containers left from an earlier run of this namespace (their machines are lost). */
  let setup: Promise<Gateway> | undefined
  const ready = () =>
    (setup ??= (async () => {
      const gateway = await ensureGateway(docker, namespace, await ensureImage(docker, IMAGES.egress))
      const leftovers = await docker.listContainers({ all: true, filters: { label: [guestLabel] } })
      await Promise.all(
        leftovers.map((one) =>
          docker
            .getContainer(one.Id)
            .remove({ force: true })
            .catch(() => undefined),
        ),
      )
      await gateway.container
        .exec({ Cmd: ['sh', '-c', 'rm -f /policies/*.json'] })
        .then((exec) => exec.start({}))
        .catch(() => undefined)
      void followDenials(gateway)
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

  return {
    name: 'docker',
    capabilities: {
      runtime: 'container',
      fork: 'files',
      snapshots: 'files',
      liveNetwork: true,
      console: false,
      egress: 'proxy',
    },
    distros: DISTROS,
    prepare: async () => {
      await Promise.all([ready(), ...DISTROS.map((distro) => imageOf(distro))])
    },
    boot: async ({ distro, memoryMiB, cpus, snapshot, network, onDenied }) => {
      const gateway = await ready()
      const saved = snapshot ? (JSON.parse(new TextDecoder().decode(snapshot)) as { image: string }) : undefined
      const image = saved?.image ?? (await imageOf(distro as Distro))
      const id = random()
      const networked = network.mode !== 'off'
      if (networked) {
        await writePolicy(gateway, id, network)
        if (onDenied) listeners.set(id, onDenied)
      }
      const forget = async () => {
        listeners.delete(id)
        if (networked) await writePolicy(gateway, id, null).catch(() => undefined)
      }
      let container: Docker.Container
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
        await forget()
        throw error
      }
      const guest = dockerGuest(docker, container, async () => {
        await container.remove({ force: true }).catch(() => undefined)
        await forget()
        pruneSoon()
      })
      void guest.exited.then(() => forget())
      // Handed over once its init is done and, with a network, its relay listens: its first command finds both
      const wait = networked
        ? '[ -e /run/machine/ready ] && (exec 3<>/dev/tcp/127.0.0.1/3128) 2>/dev/null'
        : '[ -e /run/machine/ready ]'
      const waited = await guest.exec('bash', [
        '-c',
        `for i in $(seq 400); do ${wait} && exit 0; sleep 0.025; done; exit 1`,
      ])
      if (waited.exitCode !== 0) {
        await container.remove({ force: true }).catch(() => undefined)
        await forget()
        throw new Error('the container started but its init never finished')
      }
      containers.set(guest, container)
      return Object.assign(guest, { setNetwork: (policy: NetworkPolicy) => writePolicy(gateway, id, policy) })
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
