/**
 * Which TCP ports a machine listens on, from its /proc/net/tcp and tcp6, and whether the API can reach each: it
 * connects to the guest's 127.0.0.1, so a server bound only to the machine's network address (10.0.2.15) is out of
 * reach. Pure: the script runs on the machine, the parsing here.
 */

/** Prints `tcp|<local address>|<inode>` per listening socket, then `pid|<pid>|<comm>|<socket inode>` per open socket. */
export const LISTENING_SH = `for t in tcp tcp6; do [ -r /proc/net/$t ] && awk -v t=$t 'NR>1 && $4=="0A" {print t "|" $2 "|" $10}' /proc/net/$t; done
for f in /proc/[0-9]*/fd/*; do l=$(readlink "$f" 2>/dev/null) || continue; case "$l" in socket:*) p=\${f#/proc/}; p=\${p%%/*}; i=\${l#socket:[}; echo "pid|$p|$(cat /proc/$p/comm 2>/dev/null)|\${i%]}";; esac; done`

export interface Listener {
  port: number
  /** What it is bound to: `0.0.0.0` (everywhere), `127.0.0.1`, `::`, or the machine's own address. */
  address: string
  /** Whether the API reaches it (fetch_port, wait_for_port): bound to everywhere or to localhost. */
  reachable: boolean
  pid: number | null
  command: string | null
}

const ipv4 = (hex: string) =>
  hex
    .match(/../g)!
    .reverse()
    .map((byte) => Number.parseInt(byte, 16))
    .join('.')

const ipv6 = (hex: string) => {
  if (/^0+$/.test(hex)) return '::'
  if (hex === '00000000000000000000000001000000') return '::1'
  // An IPv4 address mapped into IPv6 (::ffff:a.b.c.d): its last word
  if (hex.startsWith('0000000000000000FFFF0000')) return ipv4(hex.slice(24))
  return hex.toLowerCase()
}

const REACHABLE = new Set(['0.0.0.0', '127.0.0.1', '::'])

export const parseListening = (output: string): Listener[] => {
  const owners = new Map<string, { pid: number; command: string }>()
  const sockets: Array<{ kind: string; local: string; inode: string }> = []
  for (const line of output.split('\n')) {
    const [kind = '', a = '', b = '', c = ''] = line.trim().split('|')
    if (kind === 'pid') owners.set(c, { pid: Number(a), command: b })
    else if (kind === 'tcp' || kind === 'tcp6') sockets.push({ kind, local: a, inode: b })
  }
  const seen = new Set<string>()
  return sockets
    .flatMap(({ kind, local, inode }) => {
      const [hexAddress = '', hexPort = '0'] = local.split(':')
      const address = kind === 'tcp' ? ipv4(hexAddress) : ipv6(hexAddress)
      const port = Number.parseInt(hexPort, 16)
      const key = `${address}:${port}`
      if (seen.has(key)) return []
      seen.add(key)
      const owner = owners.get(inode)
      return [
        { port, address, reachable: REACHABLE.has(address), pid: owner?.pid ?? null, command: owner?.command ?? null },
      ]
    })
    .sort((x, y) => x.port - y.port)
}
