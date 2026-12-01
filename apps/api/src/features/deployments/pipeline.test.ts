/** What a deploy says when its app started but doesn't serve on $PORT: where it listens instead, and the fix. */
import { describe, expect, it } from 'vitest'
import type { Listener } from '../ports/listening.js'
import { notServing, ranOutOfMemory } from './pipeline.js'

const on = (port: number, address = '0.0.0.0', command: string | null = 'node'): Listener =>
  ({ port, address, reachable: ['0.0.0.0', '127.0.0.1', '::'].includes(address), pid: 7, command }) as Listener

describe('an app that does not serve on its port', () => {
  it('names the port it chose instead, and both fixes', () => {
    expect(notServing(3000, 90, [on(8787, '127.0.0.1')])).toBe(
      'Nothing answered on port 3000 after 90 s, but it listens on 127.0.0.1:8787 (node): make it listen on $PORT (3000) on 0.0.0.0, or set "port": 8787 in a loaner.json.',
    )
  })

  it('says when it listens on the right port where Loaner can’t reach it', () => {
    expect(notServing(3000, 90, [on(3000, '::1')])).toContain('listens on ::1:3000 (node), which Loaner can’t reach')
  })

  it('says what to do when it listens nowhere', () => {
    expect(notServing(3000, 90, [])).toBe(
      'Nothing answered on port 3000 after 90 s: the start command must listen on $PORT (3000) on 0.0.0.0.',
    )
  })
})

describe('a step killed for its memory', () => {
  it('names the memory to deploy with next, up to the most a machine may have', () => {
    expect(ranOutOfMemory('build', 2048, 4096)).toBe(
      'build was killed (exit 137): it ran out of memory with 2048 MiB. Deploy it again with memoryMiB 4096 (up to 4096 on this server).',
    )
    expect(ranOutOfMemory('build', 4096, 4096)).toContain('the most this server gives a machine')
  })
})
