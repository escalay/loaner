import { describe, expect, it } from 'vitest'
import { parseListening } from './listening.js'

describe('listening ports', () => {
  it('reads /proc/net/tcp lines, names their process, and says which the API reaches', () => {
    const output = [
      'tcp|00000000:1F40|111', // 0.0.0.0:8000
      'tcp|0F02000A:0BB8|222', // 10.0.2.15:3000
      'tcp6|00000000000000000000000000000000:1538|333', // [::]:5432
      'pid|42|python3|111',
      'pid|43|node|222',
    ].join('\n')
    expect(parseListening(output)).toEqual([
      { port: 3000, address: '10.0.2.15', reachable: false, pid: 43, command: 'node' },
      { port: 5432, address: '::', reachable: true, pid: null, command: null },
      { port: 8000, address: '0.0.0.0', reachable: true, pid: 42, command: 'python3' },
    ])
  })
})
