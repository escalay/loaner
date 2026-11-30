/** A build that loses a layer in containerd's store runs again; any other failure is the build's answer. */
import { describe, expect, it } from 'vitest'
import { buildSteps } from './setup.js'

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
