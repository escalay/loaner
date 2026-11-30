/**
 * The unkernel driver: each machine is a Linux kernel compiled to wasm, in a worker thread of this process. Every
 * flow a networked guest opens goes through this driver's own Wisp server (127.0.0.1, one random path per boot),
 * which applies the guest's policy.
 */
import { randomBytes } from 'node:crypto'
import { createKernel, decodeSnapshot, encodeSnapshot, fetchDistro } from 'unkernel/node'
import type { Driver, Guest, RefusedFlow } from '../index.js'
import { decide, type NetworkPolicy } from '../policy.js'
import { startWispServer, type WispServer } from './wisp.js'

/** The distros a machine can run, each image fetched (and checked) once, on first use. */
export const DISTROS = ['debian', 'alpine'] as const

const random = () => randomBytes(12).toString('hex')

export const unkernelDriver = (): Driver => {
  const images = new Map<string, Promise<string>>()
  const imageOf = (distro: string) => {
    if (!images.has(distro)) images.set(distro, fetchDistro(distro))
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
      templates: false,
    },
    distros: DISTROS,
    boot: async ({ distro, memoryMiB, cpus, snapshot, network, onDenied }) => {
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
          ...(snapshot ? { restore: decodeSnapshot(snapshot) } : {}),
        })) as unknown as Guest
        void guest.exited.then(() => paths.delete(path))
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
    },
    save: async (guest) =>
      encodeSnapshot(await (guest as unknown as { snapshot(o: object): Promise<never> }).snapshot({})),
    stop: async () => {
      paths.clear()
      ;(await wisp)?.close()
      wisp = undefined
    },
  }
}
