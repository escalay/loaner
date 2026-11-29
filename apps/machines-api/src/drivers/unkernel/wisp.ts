/**
 * A Wisp v1 server (the protocol unkernel's `wisp` network backend speaks): every TCP and UDP flow a machine opens
 * arrives here as a CONNECT with its host name and port, and goes out only if `decide` says so. One WebSocket per
 * machine at `/<machineId>/<token>`, on 127.0.0.1 only, so nothing outside this process can use it.
 *
 * Frames: type (1 byte), stream id (u32 LE), payload. CONNECT {kind u8 (1 TCP, 2 UDP), port u16 LE, host utf8},
 * DATA, CONTINUE {buffer u32 LE} (flow control), CLOSE {reason u8}. A refused stream is closed with 0x48 (blocked),
 * which the guest sees as a reset connection.
 */
import dgram from 'node:dgram'
import { lookup } from 'node:dns/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import net from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'

const CONNECT = 0x01
const DATA = 0x02
const CONTINUE = 0x03
const CLOSE = 0x04
const REASON = {
  voluntary: 0x02,
  network: 0x03,
  invalid: 0x41,
  unreachable: 0x42,
  timeout: 0x43,
  refused: 0x44,
  blocked: 0x48,
}
/** Packets a TCP stream may have in flight toward us; refilled as its socket drains. */
const BUFFER_PACKETS = 128
const REFILL_EVERY = 32
/** Bytes queued toward the guest past which the upstream socket pauses. */
const WS_HIGH = 4 << 20

export type FlowKind = 'tcp' | 'udp'
export type Verdict = { allow: true } | { allow: false; why: string }

export interface WispOptions {
  /** Whether this path's token is the one handed to this machine. */
  authorize: (machineId: string, token: string) => boolean
  /** Decides a flow, given where its name resolved (empty for an address). */
  decide: (machineId: string, flow: { host: string; port: number; kind: FlowKind; addresses: string[] }) => Verdict
  /** Hears each refused flow. */
  onDenied?: (machineId: string, flow: { host: string; port: number; kind: FlowKind; why: string }) => void
}

interface Stream {
  write: (data: Buffer) => void
  teardown: () => void
}

const packet = (type: number, id: number, payload?: Uint8Array) => {
  const bytes = Buffer.allocUnsafe(5 + (payload?.length ?? 0))
  bytes[0] = type
  bytes.writeUInt32LE(id, 1)
  if (payload) bytes.set(payload, 5)
  return bytes
}
const u32 = (n: number) => {
  const bytes = Buffer.allocUnsafe(4)
  bytes.writeUInt32LE(n)
  return bytes
}
const reasonOf = (error: NodeJS.ErrnoException) =>
  (
    {
      ECONNREFUSED: REASON.refused,
      ENOTFOUND: REASON.unreachable,
      EAI_AGAIN: REASON.unreachable,
      EHOSTUNREACH: REASON.unreachable,
      ENETUNREACH: REASON.unreachable,
      ETIMEDOUT: REASON.timeout,
    } as Record<string, number>
  )[error.code ?? ''] ?? REASON.network

export const startWispServer = async ({ authorize, decide, onDenied }: WispOptions) => {
  const http = createServer((_, res) => res.writeHead(426).end())
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false })

  http.on('upgrade', (req, socket, head) => {
    const [, machineId, token] = new URL(req.url ?? '/', 'http://wisp').pathname.split('/')
    if (!machineId || !token || !authorize(machineId, token)) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => serve(ws, machineId))
  })

  const serve = (ws: WebSocket, machineId: string) => {
    const streams = new Map<number, Stream>()
    const send = (bytes: Buffer) => {
      if (ws.readyState === ws.OPEN) ws.send(bytes)
    }
    const close = (id: number, reason: number) => {
      const stream = streams.get(id)
      if (!stream) return
      streams.delete(id)
      stream.teardown()
      send(packet(CLOSE, id, Uint8Array.of(reason)))
    }
    send(packet(CONTINUE, 0, u32(BUFFER_PACKETS)))

    const openTcp = (id: number, address: string, port: number) => {
      const socket = net.connect({ host: address, port })
      socket.setNoDelay(true)
      let received = 0
      streams.set(id, {
        teardown: () => socket.destroy(),
        write: (data) => {
          const flushed = socket.write(data)
          if (++received % REFILL_EVERY) return
          if (flushed) send(packet(CONTINUE, id, u32(BUFFER_PACKETS)))
          else socket.once('drain', () => streams.has(id) && send(packet(CONTINUE, id, u32(BUFFER_PACKETS))))
        },
      })
      socket.on('data', (data: Buffer) => {
        send(packet(DATA, id, data))
        if (ws.bufferedAmount > WS_HIGH) {
          socket.pause()
          const resume = () => (ws.bufferedAmount > WS_HIGH ? setTimeout(resume, 5) : socket.resume())
          setTimeout(resume, 5)
        }
      })
      // Wisp v1 has no half-close: the far end's FIN ends the stream
      socket.on('end', () => close(id, REASON.voluntary))
      socket.on('error', (error) => close(id, reasonOf(error)))
      socket.on('close', () => close(id, REASON.voluntary))
    }

    const openUdp = (id: number, address: string, port: number) => {
      const socket = dgram.createSocket(net.isIPv6(address) ? 'udp6' : 'udp4')
      streams.set(id, {
        teardown: () => {
          try {
            socket.close()
          } catch {
            // already closed
          }
        },
        write: (data) => socket.send(data, port, address),
      })
      socket.on('message', (data) => send(packet(DATA, id, data)))
      socket.on('error', (error) => close(id, reasonOf(error)))
    }

    const onConnect = async (id: number, frame: Buffer) => {
      const kind: FlowKind | null = frame[5] === 1 ? 'tcp' : frame[5] === 2 ? 'udp' : null
      const port = frame.readUInt16LE(6)
      const host = frame.subarray(8).toString('utf8')
      // Hold the id at once, so DATA that comes while the name resolves is kept, not dropped
      const pending: Buffer[] = []
      streams.set(id, { teardown: () => undefined, write: (data) => void pending.push(data) })
      if (!kind || !host) return close(id, REASON.invalid)
      let addresses: string[] = []
      try {
        addresses = net.isIP(host) ? [] : (await lookup(host, { all: true })).map((found) => found.address)
      } catch (error) {
        return close(id, reasonOf(error as NodeJS.ErrnoException))
      }
      const verdict = decide(machineId, { host, port, kind, addresses })
      if (!streams.has(id)) return
      if (!verdict.allow) {
        onDenied?.(machineId, { host, port, kind, why: verdict.why })
        return close(id, REASON.blocked)
      }
      streams.delete(id)
      const address = net.isIP(host) ? host : addresses[0]!
      if (kind === 'tcp') openTcp(id, address, port)
      else openUdp(id, address, port)
      for (const data of pending) streams.get(id)?.write(data)
    }

    ws.on('message', (data, isBinary) => {
      if (!isBinary) return
      const frame = Buffer.isBuffer(data)
        ? data
        : Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.from(data as ArrayBuffer)
      if (frame.length < 5) return
      const id = frame.readUInt32LE(1)
      if (frame[0] === CONNECT && frame.length >= 8 && !streams.has(id)) void onConnect(id, frame)
      else if (frame[0] === DATA) streams.get(id)?.write(frame.subarray(5))
      else if (frame[0] === CLOSE) {
        const stream = streams.get(id)
        if (stream) {
          streams.delete(id)
          stream.teardown()
        }
      }
    })
    ws.on('close', () => {
      for (const stream of streams.values()) stream.teardown()
      streams.clear()
    })
  }

  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const { port } = http.address() as AddressInfo
  http.unref()
  return {
    url: (machineId: string, token: string) => `ws://127.0.0.1:${port}/${machineId}/${token}`,
    close: () => {
      for (const client of wss.clients) client.terminate()
      http.close()
    },
  }
}

export type WispServer = Awaited<ReturnType<typeof startWispServer>>
