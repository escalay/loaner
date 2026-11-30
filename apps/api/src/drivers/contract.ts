/**
 * What every driver must do for the features above it, whatever runs its guests. A new driver passes this suite
 * before the API uses it; a case whose capability the driver says it lacks is skipped, not failed. It boots Debian
 * (a few cases lean on its base tools: bash, perl, curl) and needs the internet (deb.debian.org, example.com, port 80).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Driver, Guest, RefusedFlow } from './index.js'
import { DEFAULT_NETWORK, type NetworkPolicy } from './policy.js'

const SLOW = 60_000
const MEMORY_MIB = 256
const PERL_SERVER =
  'my $s = IO::Socket::INET->new(LocalAddr => "0.0.0.0", LocalPort => 8080, Listen => 5, ReuseAddr => 1) or die $!; ' +
  'while (my $c = $s->accept) { sysread $c, my $r, 4096; print $c "HTTP/1.0 200 OK\\r\\nContent-Length: 4\\r\\n\\r\\npong"; close $c }'
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

/** Waits for a guest's user space to answer an exec. */
const ready = async (guest: Guest) => {
  for (let attempt = 0; ; attempt++) {
    try {
      await guest.exec('true')
      return guest
    } catch (error) {
      if (attempt >= 60) throw error
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
}

const readAll = async (stream: ReadableStream<Uint8Array>) => {
  let all = ''
  for await (const chunk of stream) all += text(chunk)
  return all
}

/** An HTTP request to `host` from inside the guest, the way its own tools would go (a proxy, if it has one). */
const reach = async (guest: Guest, host: string) =>
  (await guest.exec('sh', ['-c', `curl -s -m 15 -o /dev/null -w '%{http_code}' http://${host}/`])).stdout
const REACHED = /^[23]\d\d$/

/** `skip`: why this box can't run the suite (no engine for it), which skips it instead of failing. */
export const describeDriver = (
  name: string,
  makeDriver: () => Driver,
  { distro = 'debian', skip }: { distro?: string; skip?: string } = {},
) =>
  describe.skipIf(Boolean(skip))(`driver contract: ${name}${skip ? ` (skipped: ${skip})` : ''}`, () => {
    const driver = makeDriver()
    const { capabilities } = driver
    const guests: Guest[] = []
    const boot = async (network: NetworkPolicy = DEFAULT_NETWORK, extra: { snapshot?: Uint8Array } = {}) => {
      const refused: RefusedFlow[] = []
      const guest = await ready(
        await driver.boot({
          distro,
          memoryMiB: MEMORY_MIB,
          cpus: 1,
          network,
          onDenied: (flow) => refused.push(flow),
          ...extra,
        }),
      )
      guests.push(guest)
      return { guest, refused }
    }
    let guest: Guest
    let consoleBytes = 0

    beforeAll(async () => {
      expect(driver.distros).toContain(distro)
      const first = await boot()
      guest = first.guest
      guest.onOutput((bytes) => (consoleBytes += bytes.length))
    }, SLOW)
    afterAll(async () => {
      for (const one of guests) one.stop()
      await driver.stop()
    }, SLOW)

    it(
      'runs a program with input, as a given user, and gives its exit code',
      async () => {
        expect(await guest.exec('sh', ['-c', 'read x; echo "got $x"; exit 3'], { input: 'hi\n' })).toMatchObject({
          stdout: 'got hi\n',
          exitCode: 3,
        })
        expect((await guest.exec('id', ['-u'], { user: 'root' })).stdout.trim()).toBe('0')
        const bytes = await guest.exec('printf', ['\\001\\002'], { encoding: 'buffer' })
        expect([...bytes.stdout]).toEqual([1, 2])
      },
      SLOW,
    )

    it(
      'spawns a program on pipes: stdin in, stdout and stderr out, and how it ended',
      async () => {
        const cat = await guest.spawn('sh', ['-c', 'cat; echo oops >&2'], { pty: false, cwd: '/tmp', env: { A: '1' } })
        const writer = cat.stdin.getWriter()
        await writer.write(new TextEncoder().encode('abc'))
        await writer.close()
        const [out, err] = await Promise.all([readAll(cat.stdout), readAll(cat.stderr)])
        expect({ out, err, ended: await cat.ended }).toEqual({
          out: 'abc',
          err: 'oops\n',
          ended: { type: 'exit', code: 0 },
        })
        const killed = await guest.spawn('sh', ['-c', 'kill -TERM $$'], { pty: false })
        void readAll(killed.stdout)
        void readAll(killed.stderr)
        expect(await killed.ended).toMatchObject({ type: 'signal', signal: 15 })
      },
      SLOW,
    )

    it(
      'connects and fetches to a port inside, and refuses one where nothing listens',
      async () => {
        await expect(guest.connect(9)).rejects.toThrow(/ECONNREFUSED|refused/i)
        // perl-base is in every Debian image: a one-line HTTP server with no install
        const server = await guest.spawn('perl', ['-MIO::Socket::INET', '-e', PERL_SERVER], { pty: false })
        void readAll(server.stdout)
        void readAll(server.stderr)
        for (let attempt = 0; ; attempt++) {
          try {
            await (await guest.connect(8080)).close()
            break
          } catch (error) {
            if (attempt >= 120) throw error
            await new Promise((resolve) => setTimeout(resolve, 250))
          }
        }
        expect(await (await guest.fetch('http://localhost:8080/')).text()).toBe('pong')
      },
      SLOW,
    )

    it.skipIf(!capabilities.console)(
      'hears its console',
      async () => {
        const before = consoleBytes
        await guest.exec('sh', ['-c', 'echo "contract: console probe" > /dev/kmsg'], { user: 'root' })
        for (let waited = 0; consoleBytes === before && waited < 5_000; waited += 100)
          await new Promise((resolve) => setTimeout(resolve, 100))
        expect(consoleBytes).toBeGreaterThan(before)
      },
      SLOW,
    )

    it.skipIf(capabilities.snapshots === 'none')(
      'saves a guest and boots any number of copies from the bytes',
      async () => {
        await guest.exec('sh', ['-c', 'echo kept > /tmp/marker'])
        const bytes = await driver.save!(guest)
        const copies = await Promise.all([
          boot(DEFAULT_NETWORK, { snapshot: bytes }),
          boot(DEFAULT_NETWORK, { snapshot: bytes }),
        ])
        for (const copy of copies) expect((await copy.guest.exec('cat', ['/tmp/marker'])).stdout).toBe('kept\n')
        await driver.discard?.(bytes)
      },
      SLOW,
    )

    it(
      'has no network with mode off',
      async () => {
        const { guest: offline, refused } = await boot({ mode: 'off', allow: [], deny: [] })
        expect(await reach(offline, 'deb.debian.org')).not.toMatch(REACHED)
        expect(refused).toEqual([])
      },
      SLOW,
    )

    it(
      'reaches only what an allowlist names, and tells each refusal',
      async () => {
        const { guest: listed, refused } = await boot({ mode: 'allowlist', allow: ['deb.debian.org'], deny: [] })
        expect(await reach(listed, 'deb.debian.org')).toMatch(REACHED)
        expect(await reach(listed, 'example.com')).not.toMatch(REACHED)
        expect(refused).toContainEqual(expect.objectContaining({ host: 'example.com', port: 80, kind: 'tcp' }))
      },
      SLOW,
    )

    it.skipIf(!capabilities.liveNetwork)(
      'changes a running guest’s rules from its next connection',
      async () => {
        const { guest: listed } = await boot({ mode: 'allowlist', allow: [], deny: [] })
        expect(await reach(listed, 'example.com')).not.toMatch(REACHED)
        await listed.setNetwork!({ mode: 'allowlist', allow: ['example.com'], deny: [] })
        expect(await reach(listed, 'example.com')).toMatch(REACHED)
      },
      SLOW,
    )

    it.skipIf(capabilities.liveNetwork)('offers no live rule change when it says it has none', () => {
      expect(guest.setNetwork).toBeUndefined()
    })

    it(
      'ends when stopped',
      async () => {
        const { guest: doomed } = await boot()
        doomed.stop()
        await expect(doomed.exited).resolves.toHaveProperty('kind')
      },
      SLOW,
    )
  })
