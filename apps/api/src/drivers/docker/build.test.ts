/** A build that loses a layer in containerd's store runs again; any other failure is the build's answer. */
import { describe, expect, it } from 'vitest'
import { basesOf, buildSteps, ensureBase, HUB_MIRROR } from './setup.js'

const LOST =
  'failed commit on ref "layer-sha256:6788": commit failed: rename /state/docker/containerd/daemon/io.containerd.content.v1.content/ingest/16eb4bf9/data /state/docker/.../blobs/sha256/6788: no such file or directory'

const LOST_LEASE =
  'failed to export layer: CreateDiff: NotFound: mount callback failed on /var/lib/docker/containerd/daemon/tmpmounts/containerd-mount32: failed to commit: lease does not exist: not found'

/** A Docker whose builds answer these steps, one list per build, counting the builds. */
const fakeDocker = (answers: { error?: string; stream?: string }[][]) => {
  let builds = 0
  return {
    docker: {
      buildImage: async () => builds++ as never,
      modem: {
        followProgress: (build: number, done: (error: null, output: unknown[]) => void) => done(null, answers[build]!),
      },
    } as never,
    builds: () => builds,
  }
}

describe('a build', () => {
  it('runs again when containerd lost a layer, and stops once it works', async () => {
    const fake = fakeDocker([[{ error: LOST }], [{ stream: 'Successfully built' }]])
    expect(await buildSteps(fake.docker, { context: '.', src: [] }, { t: 'x:1' })).toEqual([
      { stream: 'Successfully built' },
    ])
    expect(fake.builds()).toBe(2)
  })

  it('runs again when containerd dropped the lease of a layer it was exporting', async () => {
    const fake = fakeDocker([[{ error: LOST_LEASE }], [{ stream: 'Successfully built' }]])
    expect(await buildSteps(fake.docker, { context: '.', src: [] }, { t: 'x:1' })).toEqual([
      { stream: 'Successfully built' },
    ])
    expect(fake.builds()).toBe(2)
  })

  it('gives up after three tries, and never retries another failure', async () => {
    const lost = fakeDocker([[{ error: LOST }], [{ error: LOST }], [{ error: LOST }], [{ stream: 'never' }]])
    expect((await buildSteps(lost.docker, { context: '.', src: [] }, { t: 'x:1' }))[0]!.error).toContain('ingest')
    expect(lost.builds()).toBe(3)
    const broken = fakeDocker([[{ error: 'RUN pip install: exit code 1' }], [{ stream: 'never' }]])
    await buildSteps(broken.docker, { context: '.', src: [] }, { t: 'x:1' })
    expect(broken.builds()).toBe(1)
  })
})

describe('a base image', () => {
  it('is read from every FROM, with its tag, never a stage of the same file or scratch', () => {
    expect(
      basesOf('FROM node:26-alpine AS build\nRUN x\nFROM build\nFROM --platform=linux/amd64 debian\nFROM scratch'),
    ).toEqual(['node:26-alpine', 'debian:latest'])
    expect(basesOf('FROM ghcr.io/acme/base:1 AS base\nFROM base')).toEqual(['ghcr.io/acme/base:1'])
  })

  /** An engine whose Docker Hub answers its pull limit, and records what was pulled and tagged. */
  const engine = (hub: 'limited' | 'down' | 'up') => {
    const pulled: string[] = []
    const tagged: string[] = []
    const docker = {
      getImage: (name: string) => ({
        inspect: async () => (tagged.includes(name) ? {} : Promise.reject(new Error('no such image'))),
        tag: async ({ repo, tag }: { repo: string; tag: string }) => void tagged.push(`${repo}:${tag}`),
      }),
      pull: async (image: string) => (pulled.push(image), image),
      modem: {
        followProgress: (image: string, done: (error: Error | null, output: unknown[]) => void) =>
          image.startsWith(HUB_MIRROR) || hub === 'up'
            ? done(null, [{ status: 'Downloaded' }])
            : hub === 'limited'
              ? done(null, [{ error: 'toomanyrequests: You have reached your unauthenticated pull rate limit.' }])
              : done(new Error('connection refused'), []),
      },
    }
    return { docker: docker as never, pulled, tagged }
  }

  it('comes from Google’s mirror of Docker Hub when Hub refuses it for its limit, under its own name', async () => {
    const limited = engine('limited')
    await ensureBase(limited.docker, 'debian:trixie-slim')
    expect(limited.pulled).toEqual(['debian:trixie-slim', `${HUB_MIRROR}/library/debian:trixie-slim`])
    expect(limited.tagged).toEqual(['debian:trixie-slim'])
  })

  it('is pulled from Docker Hub when it answers, and another registry’s or another failure is left to the build', async () => {
    const up = engine('up')
    await ensureBase(up.docker, 'node:26-alpine')
    expect(up.pulled).toEqual(['node:26-alpine'])
    const other = engine('limited')
    await ensureBase(other.docker, 'ghcr.io/acme/base:1')
    expect(other.pulled).toEqual(['ghcr.io/acme/base:1'])
    const down = engine('down')
    await ensureBase(down.docker, 'alpine:3.24')
    expect(down.pulled).toEqual(['alpine:3.24'])
  })
})
