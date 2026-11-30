import Docker from 'dockerode'
import { afterAll, describe, expect, it } from 'vitest'
import type { Guest } from '../index.js'
import { dockerDriver } from './driver.js'

const engine = await new Docker()
  .ping()
  .then(() => true)
  .catch(() => false)

describe.skipIf(!engine)('templates on docker', () => {
  const driver = dockerDriver({ namespace: 'machines-api-templates' })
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

  it.each([
    ['node:22-bookworm-slim', 'debian', 'node --version', /^v22\./],
    ['python:3.13-alpine', 'alpine', 'python3 --version', /^Python 3\.13/],
  ])(
    'turns %s into a machine (%s) that keeps the image’s own tools on its path',
    async (image, distro, check, says) => {
      expect(await driver.template!({ image })).toEqual({ distro })
      const guest = await machineFrom({ image })
      expect((await guest.exec('sh', ['-c', 'whoami; echo $HOME; sudo -n true && echo sudo-ok'])).stdout).toBe(
        'user\n/home/user\nsudo-ok\n',
      )
      expect((await guest.exec('sh', ['-c', check])).stdout).toMatch(says)
    },
    600_000,
  )

  it('builds one from a Dockerfile', async () => {
    const dockerfile =
      'FROM debian:trixie-slim\nRUN apt-get update && apt-get install -y --no-install-recommends cowsay\nENV GREETING=moo\n'
    const guest = await machineFrom({ dockerfile })
    expect((await guest.exec('sh', ['-c', '/usr/games/cowsay "$GREETING" | grep -c moo'])).stdout.trim()).toBe('1')
  }, 600_000)

  it('says why an image can’t become a machine', async () => {
    await expect(driver.template!({ image: 'busybox:1.37' })).rejects.toThrow(/neither apt nor apk/)
  }, 300_000)
})
