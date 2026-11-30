/**
 * The egress gateway for docker machines. A machine has no network of its own; its one way out is an HTTP proxy on a
 * unix socket made for it alone (`/sockets/<id>/egress.sock`, mounted into that machine only), which applies its
 * policy (`/policies/<id>.json`, written by the API) to every request: plain HTTP and CONNECT (HTTPS, git, anything
 * that speaks to a proxy). Each refusal is a JSON line on stdout, which the API follows. Runs as `node egress.ts`.
 */
import { lookup } from 'node:dns/promises'
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, watch } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { decide, type NetworkPolicy } from '../../policy.ts'

const SOCKETS = '/sockets'
const POLICIES = '/policies'
const ID = /^[a-z0-9]{8,64}$/
const HOP_HEADERS = ['proxy-authorization', 'proxy-connection', 'connection', 'keep-alive', 'te', 'trailer', 'upgrade']

type Verdict = { allow: true; address: string } | { allow: false; why: string; status: number }

const policyOf = (id: string): NetworkPolicy | undefined => {
  try {
    return JSON.parse(readFileSync(`${POLICIES}/${id}.json`, 'utf8')) as NetworkPolicy
  } catch {
    return undefined
  }
}

const judge = async (id: string, host: string, port: number): Promise<Verdict> => {
  const policy = policyOf(id)
  if (!policy || policy.mode === 'off') return { allow: false, why: 'the machine has no network', status: 403 }
  let addresses: string[] = []
  if (!net.isIP(host))
    try {
      addresses = (await lookup(host, { all: true })).map((found) => found.address)
    } catch {
      return { allow: false, why: `${host} does not resolve`, status: 502 }
    }
  const verdict = decide(policy, host, port, addresses)
  if (!verdict.allow) {
    console.log(JSON.stringify({ denied: id, host, port, kind: 'tcp', why: verdict.why }))
    return { allow: false, why: verdict.why, status: 403 }
  }
  // The address it was judged by is the one it reaches, so a name can't change its answer in between
  return { allow: true, address: net.isIP(host) ? host : addresses[0]! }
}

const refusal = (host: string, port: number, why: string) =>
  `machines-api egress: ${host}:${port} refused: ${why}. The machine's networkDenials say how to allow it.\n`

/** `example.com:443` or `[2001:db8::1]:443`. */
const hostPort = (target: string) => {
  const found = /^\[?([^\]]+?)\]?:(\d+)$/.exec(target)
  return found ? { host: found[1]!, port: Number(found[2]) } : undefined
}

const serve = (id: string) => {
  const server = http.createServer(async (req, res) => {
    let url: URL
    try {
      url = new URL(req.url ?? '')
    } catch {
      res
        .writeHead(400, { 'content-type': 'text/plain' })
        .end('machines-api egress: this is a proxy; ask for a full URL\n')
      return
    }
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
    const verdict = await judge(id, url.hostname, port)
    if (!verdict.allow) {
      res.writeHead(verdict.status, { 'content-type': 'text/plain' }).end(refusal(url.hostname, port, verdict.why))
      return
    }
    const headers: Record<string, string | string[] | undefined> = { ...req.headers, host: url.host }
    for (const name of HOP_HEADERS) delete headers[name]
    const upstream = http.request(
      {
        host: verdict.address,
        port,
        method: req.method,
        path: `${url.pathname}${url.search}`,
        headers,
        setHost: false,
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers)
        answer.pipe(res)
      },
    )
    upstream.on('error', (error) => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' })
      res.end(`machines-api egress: ${url.host}: ${error.message}\n`)
    })
    req.pipe(upstream)
  })

  server.on('connect', async (req, socket: net.Socket, head: Buffer) => {
    socket.on('error', () => socket.destroy())
    const target = hostPort(req.url ?? '')
    if (!target) return socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
    const verdict = await judge(id, target.host, target.port)
    if (!verdict.allow) {
      const body = refusal(target.host, target.port, verdict.why)
      const status = verdict.status === 403 ? '403 Forbidden' : '502 Bad Gateway'
      return socket.end(
        `HTTP/1.1 ${status}\r\ncontent-type: text/plain\r\ncontent-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
      )
    }
    const upstream = net.connect(target.port, verdict.address, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    upstream.setNoDelay(true)
    upstream.on('error', (error) => {
      if (socket.writable) socket.end(`HTTP/1.1 502 Bad Gateway\r\n\r\n${error.message}\n`)
    })
    socket.on('close', () => upstream.destroy())
  })

  const dir = `${SOCKETS}/${id}`
  const path = `${dir}/egress.sock`
  mkdirSync(dir, { recursive: true })
  rmSync(path, { force: true })
  server.listen(path, () => chmodSync(path, 0o666))
  return server
}

const servers = new Map<string, http.Server>()

/** Opens a socket for each machine with a policy, and closes the sockets of machines that have none any more. */
const reconcile = () => {
  const wanted = new Set(
    readdirSync(POLICIES)
      .filter((file) => file.endsWith('.json'))
      .map((file) => file.slice(0, -5))
      .filter((id) => ID.test(id)),
  )
  for (const id of wanted) if (!servers.has(id)) servers.set(id, serve(id))
  for (const [id, server] of servers)
    if (!wanted.has(id)) {
      servers.delete(id)
      server.close()
      rmSync(`${SOCKETS}/${id}`, { recursive: true, force: true })
    }
}

mkdirSync(POLICIES, { recursive: true })
mkdirSync(SOCKETS, { recursive: true })
reconcile()
let pending: NodeJS.Timeout | undefined
watch(POLICIES, () => {
  clearTimeout(pending)
  pending = setTimeout(reconcile, 10)
})
// A missed event can't leave a machine without its socket for long
setInterval(reconcile, 2_000).unref()
// As its container's first process it has no default signal handling: stop at once when its engine stops it
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => process.exit(0))
console.log(JSON.stringify({ ready: true, machines: servers.size }))
