import Docker from 'dockerode'
import { afterAll, describe, expect, it } from 'vitest'
import type { Guest } from '../index.js'
import { dockerDriver } from './driver.js'

const engine = await new Docker()
  .ping()
  .then(() => true)
  .catch(() => false)

describe.skipIf(!engine)('templates on docker', () => {
  const driver = dockerDriver({ namespace: 'loaner-templates' })
  const guests: Guest[] = []
  afterAll(async () => {
    for (const guest of guests) guest.stop()
    await driver.stop()
  })
  const machineFrom = async (template: { image?: string; dockerfile?: string }) => {
    const guest = await driver.boot({
      distro: 'debian',
      memoryMiB: 512,
      cpus: 1,
      network: { mode: 'off', allow: [], deny: [] },
      template,
    })
    guests.push(guest)
    return guest
  }

  // A Dockerfile build is test/containers.test.ts's, through the API
  it('turns an image into a machine that keeps the image’s own tools on its path', async () => {
    const image = 'python:3.13-alpine'
    expect(await driver.template!({ image })).toEqual({ distro: 'alpine' })
    const guest = await machineFrom({ image })
    expect((await guest.exec('sh', ['-c', 'whoami; echo $HOME; sudo -n true && echo sudo-ok'])).stdout).toBe(
      'user\n/home/user\nsudo-ok\n',
    )
    expect((await guest.exec('sh', ['-c', 'python3 --version'])).stdout).toMatch(/^Python 3\.13/)
  }, 600_000)

  it('says why an image can’t become a machine', async () => {
    await expect(driver.template!({ image: 'busybox:1.37' })).rejects.toThrow(/neither apt nor apk/)
  }, 300_000)
})
