/**
 * Each machine's network, the product half: its policy, and the flows its driver refused lately. A refusal is told on
 * the feed (`network.denied`, once a minute per host and port) and kept, so a command that failed for it can say why:
 * the guest itself only sees a reset connection. Enforcing the policy is the driver's job (`drivers/`).
 */
import type { Events } from '../../kit/events/index.js'
import type { FlowKind, RefusedFlow } from '../../drivers/index.js'
import type { NetworkPolicy } from '../../drivers/policy.js'

export interface Denial {
  at: string
  host: string
  port: number
  kind: FlowKind
  why: string
  /** The change that lets it through. */
  allow: string
}

const KEEP_DENIALS = 50
/** Machines whose denials are kept after they end, so a finished command still says what was refused. */
const KEEP_MACHINES = 200
const TELL_EVERY_MS = 60_000

/** What to PATCH to let a refused flow through. */
export const allowHint = (machineId: string, policy: NetworkPolicy, host: string, port: number) =>
  `PATCH /api/v1/machines/${machineId} {"network": {"mode": "${policy.mode}", "allow": ${JSON.stringify([...policy.allow, host])}}}${port ? ` (or "${host}:${port}" for that port only)` : ''}`

export const createNetwork = (events: Events) => {
  const machines = new Map<string, { policy: NetworkPolicy; owner: string | null }>()
  const denials = new Map<string, Denial[]>()
  const told = new Map<string, number>()

  const refused = (id: string, flow: RefusedFlow) => {
    const machine = machines.get(id)
    if (!machine) return
    const denial: Denial = {
      at: new Date().toISOString(),
      ...flow,
      allow: allowHint(id, machine.policy, flow.host, flow.port),
    }
    denials.set(id, [...(denials.get(id) ?? []), denial].slice(-KEEP_DENIALS))
    for (const oldest of [...denials.keys()].slice(0, Math.max(0, denials.size - KEEP_MACHINES))) denials.delete(oldest)
    const key = `${id} ${flow.host}:${flow.port}`
    if (Date.now() - (told.get(key) ?? 0) < TELL_EVERY_MS) return
    told.set(key, Date.now())
    void events.emit('network.denied', { subject: id, owner: machine.owner, data: { ...denial } })
  }

  return {
    /** Registers a machine about to boot; its driver calls the function this returns for each refused flow. */
    attach: (machineId: string, policy: NetworkPolicy, owner: string | null) => {
      machines.set(machineId, { policy, owner })
      return (flow: RefusedFlow) => refused(machineId, flow)
    },
    /** A running machine's new rules (its driver applies them; this keeps the hints right). */
    set: (machineId: string, policy: NetworkPolicy) => {
      const machine = machines.get(machineId)
      if (machine) machine.policy = policy
    },
    denialsOf: (machineId: string, { from, to }: { from?: string; to?: string } = {}) =>
      (denials.get(machineId) ?? []).filter((denial) => (!from || denial.at >= from) && (!to || denial.at <= to)),
    /** A machine ended (its denials stay a while, for its commands' cards). */
    forget: (machineId: string) => {
      machines.delete(machineId)
      for (const key of told.keys()) if (key.startsWith(`${machineId} `)) told.delete(key)
    },
  }
}

export type Network = ReturnType<typeof createNetwork>
