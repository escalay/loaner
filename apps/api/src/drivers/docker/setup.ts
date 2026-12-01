/**
 * What the docker driver needs on its engine before the first machine: the machine images and the egress gateway,
 * each built from this folder (tagged by a hash of its files, so a change rebuilds it and nothing else does), and
 * the gateway's two volumes. Everything is made on first use, so any Docker engine works with no setup of its own.
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
    repository: 'loaner/guest-debian',
  },
  alpine: {
    context: here('./images/'),
    files: ['alpine.Dockerfile', 'machine-init.sh', 'proxy.sh', 'poweroff.sh'],
    dockerfile: 'alpine.Dockerfile',
    repository: 'loaner/guest-alpine',
  },
  egress: {
    context: here('../'),
    files: ['policy.ts', 'docker/egress/egress.ts', 'docker/egress/Dockerfile'],
    dockerfile: 'docker/egress/Dockerfile',
    repository: 'loaner/egress',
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

/** What Docker Hub answers an anonymous pull past its limit, from a shared address (CI runners, a VPS range). */
const PULL_LIMIT = /429|toomanyrequests|pull rate limit/i
/** Google's public mirror of Docker Hub's official images: the same images, under `library/<name>`. */
export const HUB_MIRROR = 'mirror.gcr.io'

/** The images a Dockerfile builds from, with their tag (`:latest` if none), leaving out its own stages and scratch. */
export const basesOf = (dockerfile: string) => {
  const stages = new Set<string>()
  const bases: string[] = []
  for (const line of dockerfile.split('\n')) {
    const from = /^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i.exec(line)
    if (!from) continue
    const [, image, stage] = from as unknown as [string, string, string | undefined]
    if (image !== 'scratch' && !stages.has(image.toLowerCase()) && !image.includes('$'))
      bases.push(/:[^/]+$|@/.test(image) ? image : `${image}:latest`)
    if (stage) stages.add(stage.toLowerCase())
  }
  return bases
}

/** Pulls an image, failing with what the registry said. */
const pull = async (docker: Pick<Docker, 'pull' | 'modem'>, image: string) => {
  const stream = await docker.pull(image)
  await new Promise<void>((resolve, reject) =>
    docker.modem.followProgress(stream, (error, output: { error?: string }[] = []) => {
      const failed = error ?? output.find((step) => step.error)?.error
      return failed ? reject(new Error(String(failed instanceof Error ? failed.message : failed))) : resolve()
    }),
  )
}

/**
 * A base image on the engine before a build asks for it. When Docker Hub refuses the pull for its limit, an official
 * image (no registry or owner in its name) comes from Google's mirror instead, tagged under its own name, so the
 * Dockerfile's FROM finds it here. Any other failure is left to the build, which says it the same way.
 */
export const ensureBase = async (docker: Pick<Docker, 'pull' | 'modem' | 'getImage'>, image: string) => {
  if (await exists(docker as Docker, image)) return
  try {
    await pull(docker, image)
  } catch (error) {
    const official = !image.includes('/') && !image.includes('@')
    if (!official || !PULL_LIMIT.test((error as Error).message)) return
    const mirrored = `${HUB_MIRROR}/library/${image}`
    await pull(docker, mirrored)
    const [repo, tag] = image.split(':') as [string, string]
    await docker.getImage(mirrored).tag({ repo, tag })
  }
}

/**
 * Docker 29's containerd store sometimes loses a layer while it commits it: pulling a base image ("ingest/… no such
 * file"), or exporting a built one ("lease does not exist").
 */
const LOST_LAYER = /ingest\/[0-9a-f]+\/data[^\n]*no such file or directory|failed to commit: lease does not exist/

/**
 * Runs a build and returns its steps. A layer the store lost while committing it fails the
 * build, but what was fetched stays: the same build runs again, up to three times in all.
 */
export const buildSteps = async (
  docker: Pick<Docker, 'buildImage' | 'modem'>,
  context: { context: string; src: string[] },
  options: { t: string; dockerfile?: string },
) => {
  for (let attempt = 1; ; attempt++) {
    const stream = await docker.buildImage(context, options)
    const steps = await new Promise<{ error?: string; stream?: string }[]>((resolve, reject) =>
      docker.modem.followProgress(stream, (error, output) => (error ? reject(error) : resolve(output ?? []))),
    )
    const failed = steps.find((step) => step.error)
    if (!failed || !LOST_LAYER.test(failed.error!) || attempt === 3) return steps
  }
}

/** The image, built now unless the engine has it already. */
export const ensureImage = async (docker: Docker, spec: ImageSpec) => {
  const tag = tagOf(spec)
  if (await exists(docker, tag)) return tag
  for (const base of basesOf(readFileSync(join(spec.context, spec.dockerfile), 'utf8'))) await ensureBase(docker, base)
  const steps = await buildSteps(
    docker,
    { context: spec.context, src: spec.files },
    { t: tag, ...(spec.dockerfile ? { dockerfile: spec.dockerfile } : {}) },
  )
  const failed = steps.find((step) => step.error)
  // Another API or process on this engine may build the same tag at the same moment, and Docker answers the loser
  // "AlreadyExists": the image is there all the same
  if (failed && (await exists(docker, tag))) return tag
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
      `the docker namespace "${namespace}" belongs to another Loaner (instance ${claimedBy}) on this engine: give this one its own DOCKER_NAMESPACE, or leave DOCKER_NAMESPACE unset for an automatic one`,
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

/** The machine layer's own files, whose hash is part of every template's tag (editing them rebuilds templates). */
const LAYER_FILES = ['machine-init.sh', 'proxy.sh', 'poweroff.sh', 'machine-layer.sh']
const layerDockerfile = (base: string) => `FROM ${base}
USER root
COPY ${LAYER_FILES.join(' ')} /usr/local/lib/machine/
RUN sh /usr/local/lib/machine/machine-layer.sh
ENV PATH=/home/user/.local/bin:/usr/local/sbin:$PATH LANG=C.UTF-8 DEBIAN_FRONTEND=noninteractive
WORKDIR /home/user
LABEL loaner.image=template
ENTRYPOINT ["/usr/local/lib/machine/tini", "--", "/usr/local/lib/machine/machine-init.sh"]
CMD []
`

/** Builds `files` (name → content) as a context into `tag`, failing with the build's own last words. */
const buildFrom = async (docker: Docker, files: Record<string, string>, tag: string) => {
  const dir = mkdtempSync(join(tmpdir(), 'machines-build-'))
  try {
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
    for (const base of basesOf(files.Dockerfile ?? '')) await ensureBase(docker, base)
    const steps = await buildSteps(docker, { context: dir, src: Object.keys(files) }, { t: tag })
    const failed = steps.find((step) => step.error)
    // A concurrent build of the same template won: its image is the one asked for
    if (failed && (await exists(docker, tag))) return tag
    if (failed || !(await exists(docker, tag))) {
      const said = steps
        .map((step) => step.stream ?? '')
        .join('')
        .trim()
        .split('\n')
        .slice(-12)
        .join('\n')
      throw new Error(`${failed?.error ?? 'the build made no image'}\n${said}`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** What a template is made from: an image to start from, or a Dockerfile (FROM, RUN, ENV: no files to COPY). */
export interface TemplateSource {
  image?: string
  dockerfile?: string
}

/** A template's tag: the hash of what it is made from and of the machine layer. */
export const templateTag = (source: TemplateSource) => {
  const hash = createHash('sha256').update(JSON.stringify([source.image ?? null, source.dockerfile ?? null]))
  for (const file of LAYER_FILES) hash.update(file).update(readFileSync(here(`./images/${file}`)))
  return `loaner/template:${hash.digest('hex').slice(0, 16)}`
}

/** The template's image on this engine, built now (its base, then the machine layer) unless it has it already. */
export const ensureTemplate = async (docker: Docker, source: TemplateSource) => {
  const tag = templateTag(source)
  if (await exists(docker, tag)) return tag
  let base = source.image
  if (source.dockerfile) {
    base = tag.replace('loaner/template:', 'loaner/template-base:')
    await buildFrom(docker, { Dockerfile: source.dockerfile }, base)
  }
  if (!base) throw new Error('a template is made from an image or a Dockerfile')
  await buildFrom(
    docker,
    {
      Dockerfile: layerDockerfile(base),
      ...Object.fromEntries(LAYER_FILES.map((file) => [file, readFileSync(here(`./images/${file}`), 'utf8')])),
    },
    tag,
  )
  return tag
}

/** Which distro a template's machines run (`debian` for Debian and Ubuntu, `alpine`), as its layer noted. */
export const distroOf = async (docker: Docker, tag: string) => {
  const container = await docker.createContainer({
    Image: tag,
    Entrypoint: ['cat'],
    Cmd: ['/usr/local/lib/machine/distro'],
    HostConfig: { NetworkMode: 'none' },
  })
  try {
    await container.start()
    await container.wait()
    const logs = (await container.logs({ stdout: true })) as unknown as Buffer
    // The log is framed (8-byte headers): the distro name is the only word in it
    return /\b(debian|alpine)\b/.exec(logs.toString('latin1'))?.[1] ?? 'debian'
  } finally {
    await container.remove({ force: true }).catch(() => undefined)
  }
}
