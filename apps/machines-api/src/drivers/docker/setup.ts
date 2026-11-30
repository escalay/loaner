/**
 * What the docker driver needs on its engine before the first machine: the machine images and the egress gateway,
 * each built from this folder (tagged by a hash of its files, so a change rebuilds it and nothing else does), and
 * the gateway's two volumes. Everything is made on first use, so any Docker engine works with no setup of its own.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type Docker from 'dockerode'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))

interface ImageSpec {
  /** Its build context, and the files sent from it (the Dockerfile among them). */
  context: string
  files: string[]
  dockerfile: string
  repository: string
}

export const IMAGES = {
  debian: {
    context: here('./images/'),
    files: ['debian.Dockerfile', 'machine-init.sh', 'proxy.sh', 'poweroff.sh'],
    dockerfile: 'debian.Dockerfile',
    repository: 'machines-api/guest-debian',
  },
  alpine: {
    context: here('./images/'),
    files: ['alpine.Dockerfile', 'machine-init.sh', 'proxy.sh', 'poweroff.sh'],
    dockerfile: 'alpine.Dockerfile',
    repository: 'machines-api/guest-alpine',
  },
  egress: {
    context: here('../'),
    files: ['policy.ts', 'docker/egress/egress.ts', 'docker/egress/Dockerfile'],
    dockerfile: 'docker/egress/Dockerfile',
    repository: 'machines-api/egress',
  },
} satisfies Record<string, ImageSpec>

export type Distro = 'debian' | 'alpine'

/** `repository:hash`, the hash of every file it is built from. */
export const tagOf = (spec: ImageSpec) => {
  const hash = createHash('sha256')
  for (const file of spec.files) hash.update(file).update(readFileSync(`${spec.context}/${file}`))
  return `${spec.repository}:${hash.digest('hex').slice(0, 12)}`
}

const exists = (docker: Docker, tag: string) =>
  docker
    .getImage(tag)
    .inspect()
    .then(
      () => true,
      () => false,
    )

/** The image, built now unless the engine has it already. */
export const ensureImage = async (docker: Docker, spec: ImageSpec) => {
  const tag = tagOf(spec)
  if (await exists(docker, tag)) return tag
  const stream = await docker.buildImage(
    { context: spec.context, src: spec.files },
    { t: tag, dockerfile: spec.dockerfile },
  )
  const steps = await new Promise<{ error?: string; stream?: string }[]>((resolve, reject) =>
    docker.modem.followProgress(stream, (error, output) => (error ? reject(error) : resolve(output ?? []))),
  )
  const failed = steps.find((step) => step.error)
  if (failed || !(await exists(docker, tag)))
    throw new Error(
      `building ${tag} failed: ${
        failed?.error ??
        steps
          .map((step) => step.stream ?? '')
          .join('')
          .slice(-2_000)
      }`,
    )
  // Older builds of it go (an engine refuses one a container still runs from, which then stays)
  const older = await docker.listImages({ filters: { reference: [spec.repository] } }).catch(() => [])
  for (const image of older)
    for (const name of image.RepoTags ?? [])
      if (name !== tag)
        await docker
          .getImage(name)
          .remove()
          .catch(() => undefined)
  return tag
}

export interface Gateway {
  container: Docker.Container
  socketsVolume: string
}

/**
 * The egress gateway container, running the current image (an older one is replaced), with its two volumes. It
 * carries the ID of the API that owns the namespace (`owner`): another API finding it refuses the namespace rather
 * than sweep that API's machines.
 */
export const ensureGateway = async (
  docker: Docker,
  namespace: string,
  image: string,
  owner?: string,
): Promise<Gateway> => {
  const name = `${namespace}-egress`
  const socketsVolume = `${namespace}-sockets`
  const policiesVolume = `${namespace}-policies`
  for (const volume of [socketsVolume, policiesVolume])
    await docker
      .getVolume(volume)
      .inspect()
      .catch(() => docker.createVolume({ Name: volume, Labels: { [`${namespace}.volume`]: 'egress' } }))
  const existing = await docker
    .getContainer(name)
    .inspect()
    .catch(() => undefined)
  const claimedBy = existing?.Config.Labels?.[`${namespace}.owner`]
  if (owner && claimedBy && claimedBy !== owner)
    throw new Error(
      `the docker namespace "${namespace}" belongs to another Machines API (instance ${claimedBy}) on this engine: give this one its own DOCKER_NAMESPACE, or leave DOCKER_NAMESPACE unset for an automatic one`,
    )
  if (existing && existing.Config.Image !== image) await docker.getContainer(name).remove({ force: true })
  if (!existing || existing.Config.Image !== image)
    await docker
      .createContainer({
        name,
        Image: image,
        Labels: { [`${namespace}.egress`]: '1', ...(owner ? { [`${namespace}.owner`]: owner } : {}) },
        HostConfig: {
          RestartPolicy: { Name: 'unless-stopped' },
          Mounts: [
            { Type: 'volume', Source: socketsVolume, Target: '/sockets' },
            { Type: 'volume', Source: policiesVolume, Target: '/policies' },
          ],
        },
      })
      .catch(async (error: { statusCode?: number }) => {
        // Another process made it in between: use that one
        if (error.statusCode !== 409) throw error
      })
  const container = docker.getContainer(name)
  if (!(await container.inspect()).State.Running) await container.start().catch(() => undefined)
  return { container, socketsVolume }
}
