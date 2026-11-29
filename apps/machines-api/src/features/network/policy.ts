/**
 * What a machine may reach. Every outbound flow (TCP or UDP) reaches the API's Wisp server with its host name and
 * port; this decides. Pure: no sockets.
 *
 * - `off`: no network device at all (fixed at boot).
 * - `open`: anywhere on the internet, but never the host's LAN, loopback or a cloud metadata address, unless named
 *   in `allow` (the box's neighbours are not the internet).
 * - `allowlist`: only what `allow` names. `deny` wins over `allow` in every mode.
 *
 * Rules: `github.com` (that name), `*.github.com` (it and every name under it), `10.0.0.0/8` or `140.82.121.3`
 * (addresses), each with an optional `:443` to limit it to one port.
 */
import { BlockList, isIP } from 'node:net'

export const NETWORK_MODES = ['off', 'open', 'allowlist'] as const
export type NetworkMode = (typeof NETWORK_MODES)[number]
export interface NetworkPolicy {
  mode: NetworkMode
  allow: string[]
  deny: string[]
}
export const DEFAULT_NETWORK: NetworkPolicy = { mode: 'open', allow: [], deny: [] }

/** Addresses a machine never reaches unless `allow` names them: the box's own networks, and cloud metadata. */
const PRIVATE = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
] as const)
  PRIVATE.addSubnet(net, bits, 'ipv4')
for (const [net, bits] of [
  ['::1', 128],
  ['::', 128],
  ['fc00::', 7],
  ['fe80::', 10],
] as const)
  PRIVATE.addSubnet(net, bits, 'ipv6')

export const isPrivate = (address: string) => {
  const family = isIP(address)
  return family ? PRIVATE.check(address, family === 6 ? 'ipv6' : 'ipv4') : false
}

/** A rule's shape: a name, a `*.` name, an address or a CIDR, with an optional port. */
export const RULE = /^(\*\.)?[a-z0-9.-]+(\/\d{1,3})?(:\d{1,5})?$|^\[?[0-9a-f:]+\]?(\/\d{1,3})?(:\d{1,5})?$/i

interface Rule {
  host: string
  wildcard: boolean
  cidr?: { net: string; bits: number; family: 'ipv4' | 'ipv6' }
  port?: number
}

const parse = (rule: string): Rule => {
  let text = rule.trim().toLowerCase()
  let port: number | undefined
  const portAt = /:(\d{1,5})$/.exec(text)
  // An IPv6 address has colons of its own: only a bracketed one, or a name or IPv4, carries a port
  if (portAt && (!text.includes(':') || text.indexOf(':') === portAt.index || text.startsWith('['))) {
    port = Number(portAt[1])
    text = text.slice(0, portAt.index)
  }
  text = text.replace(/^\[|\]$/g, '')
  const wildcard = text.startsWith('*.')
  const host = wildcard ? text.slice(2) : text
  const [net = host, bits] = host.split('/')
  const family = isIP(net)
  if (family)
    return {
      host: net,
      wildcard: false,
      cidr: { net, bits: bits ? Number(bits) : family === 6 ? 128 : 32, family: family === 6 ? 'ipv6' : 'ipv4' },
      ...(port ? { port } : {}),
    }
  return { host, wildcard, ...(port ? { port } : {}) }
}

const matches = (rule: Rule, host: string, port: number, addresses: string[]) => {
  if (rule.port && rule.port !== port) return false
  if (rule.cidr) {
    const list = new BlockList()
    list.addSubnet(rule.cidr.net, rule.cidr.bits, rule.cidr.family)
    return [host, ...addresses].some((address) => {
      const family = isIP(address)
      return family ? list.check(address, family === 6 ? 'ipv6' : 'ipv4') : false
    })
  }
  const name = host.toLowerCase().replace(/\.$/, '')
  return rule.wildcard ? name === rule.host || name.endsWith(`.${rule.host}`) : name === rule.host
}

export type Decision = { allow: true } | { allow: false; why: string }

/**
 * Whether a flow to `host:port` may go, given the addresses the host name resolved to (checked too, so a name that
 * points at the LAN is refused like the address itself).
 */
export const decide = (policy: NetworkPolicy, host: string, port: number, addresses: string[]): Decision => {
  const allow = policy.allow.map(parse)
  const deny = policy.deny.map(parse)
  const named = (rules: Rule[]) => rules.some((rule) => matches(rule, host, port, addresses))
  if (named(deny)) return { allow: false, why: 'it is on the machine’s deny list' }
  if (named(allow)) return { allow: true }
  if (policy.mode === 'allowlist') return { allow: false, why: 'it is not on the machine’s allow list' }
  if ([host, ...addresses].some(isPrivate))
    return { allow: false, why: 'it is a private, loopback or metadata address (allow it by name to reach it)' }
  return { allow: true }
}

/** What to PATCH to let a refused flow through. */
export const allowHint = (machineId: string, policy: NetworkPolicy, host: string, port: number) =>
  `PATCH /api/v1/machines/${machineId} {"network": {"mode": "${policy.mode}", "allow": ${JSON.stringify([...policy.allow, isIP(host) ? host : host])}}}${port ? ` (or "${host}:${port}" for that port only)` : ''}`
