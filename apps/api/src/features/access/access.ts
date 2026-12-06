/**
 * Who reaches what. Scopes (the kit's) say what kind of thing a caller may do; this says which machines: a key made
 * through the API (the keys part) reaches only what it made, and its policy bounds what it may make. A deployment key
 * (API_KEYS), the owner, and anyone while auth is open (`AUTH` unset) reach everything.
 */
import { and, eq, inArray, isNotNull, notInArray, sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { ProblemError, randomLetters, type Caller, type Db } from '../../kit/index.js'
import { deployments } from '../deployments/schema.js'
import { machines } from '../machines/schema.js'
import { keyPolicies, type KeyPolicyRow } from './schema.js'

export interface KeyPolicy {
  namePrefix: string | null
  maxMachines: number | null
  maxTtlMinutes: number | null
  networkModes: string[] | null
}

export const callerOf = (c: Context) => c.get('caller' as never) as Caller | undefined

/**
 * What a caller's things are filed under: a key's name, a person's email, a signed-in agent's own client (each
 * client its own, whoever approved it); null when no one signed in.
 */
export const ownerOf = (caller: Caller | undefined): string | null =>
  !caller
    ? null
    : caller.kind === 'key'
      ? caller.name
      : caller.kind === 'person'
        ? caller.email
        : `agent:${caller.client ?? caller.owner}`

const policyOf = (row: KeyPolicyRow | undefined): KeyPolicy | null =>
  row
    ? {
        namePrefix: row.namePrefix,
        maxMachines: row.maxMachines,
        maxTtlMinutes: row.maxTtlMinutes,
        networkModes: row.networkModes ? (JSON.parse(row.networkModes) as string[]) : null,
      }
    : null

export const createAccess = ({ db, open, fixedKeys }: { db: Db; open: boolean; fixedKeys: string[] }) => {
  /** Reaches everything: a deployment key, the owner (or a person Access let in), or anyone while auth is open. */
  const seesAll = (caller: Caller | undefined) =>
    !caller
      ? open
      : caller.kind === 'key'
        ? fixedKeys.includes(caller.name)
        : caller.kind === 'person'
          ? caller.role !== 'member'
          : false

  const policy = async (keyName: string) =>
    policyOf((await db.select().from(keyPolicies).where(eq(keyPolicies.keyName, keyName)))[0])

  return {
    seesAll,
    /** The owner a list is cut to for this caller, or undefined for all of it. */
    scope: (c: Context) => (seesAll(callerOf(c)) ? undefined : (ownerOf(callerOf(c)) ?? '')),
    /** The owner to file what this caller makes under. */
    ownerFor: (c: Context) => ownerOf(callerOf(c)),
    /** Whether this caller may reach a thing filed under `owner` (a hidden one reads as missing, never as forbidden). */
    canSee: (c: Context, owner: string | null) =>
      seesAll(callerOf(c)) || (owner !== null && owner === ownerOf(callerOf(c))),
    policy,
    setPolicy: async (keyName: string, change: Partial<KeyPolicy>) => {
      const current = (await policy(keyName)) ?? {
        namePrefix: null,
        maxMachines: null,
        maxTtlMinutes: null,
        networkModes: null,
      }
      const next = { ...current, ...change }
      const row = {
        keyName,
        namePrefix: next.namePrefix,
        maxMachines: next.maxMachines,
        maxTtlMinutes: next.maxTtlMinutes,
        networkModes: next.networkModes ? JSON.stringify(next.networkModes) : null,
        updatedAt: new Date().toISOString(),
      }
      await db.insert(keyPolicies).values(row).onConflictDoUpdate({ target: keyPolicies.keyName, set: row })
      return next
    },
    /**
     * Checks what a caller is about to make against its key's policy: the names to use (a prefix filled in for a
     * machine with none), or a 403 that says what the key may do.
     */
    checkMake: async (
      c: Context,
      {
        names,
        count = names.length,
        ttlMinutes,
        networkMode,
      }: { names: Array<string | undefined>; count?: number; ttlMinutes?: number; networkMode?: string },
    ): Promise<Array<string | undefined>> => {
      const caller = callerOf(c)
      if (seesAll(caller) || caller?.kind !== 'key') return names
      const rules = await policy(caller.name)
      if (!rules) return names
      const refuse = (detail: string) =>
        new ProblemError('forbidden', {
          detail: `Key ${caller.name} may not do that: ${detail} Ask whoever runs this API to change its policy (PUT /api/v1/key-policies/${caller.name}).`,
        })
      if (rules.maxTtlMinutes !== null && ttlMinutes !== undefined && ttlMinutes > rules.maxTtlMinutes)
        throw refuse(`it gives machines at most ${rules.maxTtlMinutes} idle minutes, and this asks for ${ttlMinutes}.`)
      if (rules.networkModes && networkMode && !rules.networkModes.includes(networkMode))
        throw refuse(`its machines may use the network modes ${rules.networkModes.join(', ')}, not ${networkMode}.`)
      // What it asked for first (a name, an idle time), then whether it has room
      const prefix = rules.namePrefix
      const named = names.map((name) => {
        if (!prefix) return name
        if (name === undefined) return `${prefix}${randomLetters(6).toLowerCase()}`
        if (!name.startsWith(prefix))
          throw refuse(`its machines are named ${prefix}…, and this one is "${name}". Name it ${prefix}${name}.`)
        return name
      })
      if (rules.maxMachines !== null) {
        const [running] = await db
          .select({ count: sql<number>`count(*)` })
          .from(machines)
          .where(
            and(
              eq(machines.owner, caller.name),
              inArray(machines.status, ['booting', 'running']),
              // A deployment's machine is the deployment's: the key can't delete it, so it doesn't use a slot
              notInArray(
                machines.id,
                db.select({ id: deployments.machineId }).from(deployments).where(isNotNull(deployments.machineId)),
              ),
            ),
          )
        const have = Number(running?.count ?? 0)
        if (have + count > rules.maxMachines)
          throw refuse(
            `it runs at most ${rules.maxMachines} machines at once and has ${have} (delete one: DELETE /api/v1/machines/{id}).`,
          )
      }
      return named
    },
  }
}

export type Access = ReturnType<typeof createAccess>
