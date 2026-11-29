/**
 * The unkernel driver: each machine is a Linux kernel compiled to wasm, in a worker thread of this process.
 */
import { createKernel, decodeSnapshot, encodeSnapshot, fetchDistro } from 'unkernel/node'
import type { Driver, Guest } from '../index.js'

/** The distros a machine can run, each image fetched (and checked) once, on first use. */
export const DISTROS = ['debian', 'alpine'] as const

export const unkernelDriver = (): Driver => {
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
      })) as unknown as Guest,
    save: async (guest) =>
      encodeSnapshot(await (guest as unknown as { snapshot(o: object): Promise<never> }).snapshot({})),
  }
}
