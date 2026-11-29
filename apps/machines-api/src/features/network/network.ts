/**
 * Each machine's network: its policy, its own path on the Wisp server (one random token per boot), and the flows it
 * was refused lately. A refusal is told on the feed (`network.denied`, once a minute per host and port) and kept, so
 * a command that failed for it can say why: the guest itself only sees a reset connection.
 */
import { randomLetters } from '../../kit/index.js'
import type { Events } from '../../kit/events/index.js'
import { allowHint, decide, type NetworkPolicy } from './policy.js'
import { startWispServer, type FlowKind, type WispServer } from './wisp.js'

export interface Denial {
  at: string
  host: string
  port: number
  kind: FlowKind
  why: string
  /** The change that lets it through. */
  allow: string
}

/** What a machine boots with: no device, or a path on the Wisp server. */
export type NetSpec = { kind: 'off' } | { kind: 'wisp'; url: string }

const KEEP_DENIALS = 50
/** Machines whose denials are kept after they end, so a finished command still says what was refused. */
const KEEP_MACHINES = 200
const TELL_EVERY_MS = 60_000

export const createNetwork = (events: Events) => {
  let server: Promise<WispServer> | undefined
  const machines = new Map<string, { policy: NetworkPolicy; token: string; owner: string | null }>()
  const denials = new Map<string, Denial[]>()
  const told = new Map<string, number>()

  const serverOf = () =>
    (server ??= startWispServer({
      authorize: (id, token) => machines.get(id)?.token === token,
      decide: (id, flow) => {
        const machine = machines.get(id)
        return machine
          ? decide(machine.policy, flow.host, flow.port, flow.addresses)
          : { allow: false, why: 'the machine is gone' }
      },
      onDenied: (id, flow) => {
        const machine = machines.get(id)
        if (!machine) return
        const denial: Denial = {
          at: new Date().toISOString(),
          ...flow,
          allow: allowHint(id, machine.policy, flow.host, flow.port),
        }
        denials.set(id, [...(denials.get(id) ?? []), denial].slice(-KEEP_DENIALS))
        for (const oldest of [...denials.keys()].slice(0, Math.max(0, denials.size - KEEP_MACHINES)))
          denials.delete(oldest)
        const key = `${id} ${flow.host}:${flow.port}`
        if (Date.now() - (told.get(key) ?? 0) < TELL_EVERY_MS) return
        told.set(key, Date.now())
        void events.emit('network.denied', { subject: id, owner: machine.owner, data: { ...denial } })
      },
    }))

  return {
    /** Registers a machine about to boot, and what it boots with. */
    attach: async (machineId: string, policy: NetworkPolicy, owner: string | null): Promise<NetSpec> => {
      if (policy.mode === 'off') return { kind: 'off' }
      const token = randomLetters(24)
      machines.set(machineId, { policy, token, owner })
      return { kind: 'wisp', url: (await serverOf()).url(machineId, token) }
    },
    /** Changes a running machine's rules: they hold from its next connection. */
    set: (machineId: string, policy: NetworkPolicy) => {
      const machine = machines.get(machineId)
      if (machine) machine.policy = policy
    },
    denialsOf: (machineId: string, { from, to }: { from?: string; to?: string } = {}) =>
      (denials.get(machineId) ?? []).filter((denial) => (!from || denial.at >= from) && (!to || denial.at <= to)),
    /** A machine ended: its path closes for good (its denials stay a while, for its commands' cards). */
    forget: (machineId: string) => {
      machines.delete(machineId)
      for (const key of told.keys()) if (key.startsWith(`${machineId} `)) told.delete(key)
    },
    stop: async () => (await server)?.close(),
  }
}

export type Network = ReturnType<typeof createNetwork>
