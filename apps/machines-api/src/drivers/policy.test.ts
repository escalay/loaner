import { describe, expect, it } from 'vitest'
import { decide, isPrivate, type NetworkPolicy } from './policy.js'

const open: NetworkPolicy = { mode: 'open', allow: [], deny: [] }
const only = (allow: string[], deny: string[] = []): NetworkPolicy => ({ mode: 'allowlist', allow, deny })

describe('network policy', () => {
  it('lets an open machine reach the internet but not the box’s neighbours or cloud metadata', () => {
    expect(decide(open, 'github.com', 443, ['140.82.121.3'])).toEqual({ allow: true })
    expect(decide(open, '169.254.169.254', 80, []).allow).toBe(false)
    expect(decide(open, '10.1.2.3', 22, []).allow).toBe(false)
    // A name that points at the LAN is refused like the address
    expect(decide(open, 'sneaky.example', 80, ['192.168.1.10']).allow).toBe(false)
    expect(decide({ ...open, allow: ['192.168.1.0/24'] }, 'sneaky.example', 80, ['192.168.1.10'])).toEqual({
      allow: true,
    })
  })

  it('lets an allowlist machine reach only what it names, by name, wildcard, address or port', () => {
    const policy = only(['github.com', '*.pypi.org', '1.1.1.1:53', 'deb.debian.org:80'])
    expect(decide(policy, 'github.com', 443, []).allow).toBe(true)
    expect(decide(policy, 'api.github.com', 443, []).allow).toBe(false)
    expect(decide(policy, 'files.pypi.org', 443, []).allow).toBe(true)
    expect(decide(policy, 'pypi.org', 443, []).allow).toBe(true)
    expect(decide(policy, '1.1.1.1', 53, []).allow).toBe(true)
    expect(decide(policy, '1.1.1.1', 443, []).allow).toBe(false)
    expect(decide(policy, 'deb.debian.org', 443, [])).toEqual({
      allow: false,
      why: 'it is not on the machine’s allow list',
    })
  })

  it('lets deny win over allow', () => {
    expect(
      decide({ mode: 'open', allow: ['*.example.com'], deny: ['bad.example.com'] }, 'bad.example.com', 443, []).allow,
    ).toBe(false)
  })

  it('knows the private ranges, both families', () => {
    expect(['127.0.0.1', '172.20.0.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1'].every(isPrivate)).toBe(true)
    expect(['8.8.8.8', '2606:4700::1111'].some(isPrivate)).toBe(false)
  })
})
