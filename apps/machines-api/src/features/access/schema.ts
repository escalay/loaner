/** Per-key policies: what a made key may do, beyond its scopes. One step per change, never edited once it has run. */
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const keyPolicies = sqliteTable('key_policies', {
  /** The key's name (the keys part's, as callers are named). */
  keyName: text('key_name').primaryKey(),
  /** Every machine it makes is named with this start (`mcp-`); one with no name gets one. */
  namePrefix: text('name_prefix'),
  /** The most machines it may have running at once. */
  maxMachines: integer('max_machines'),
  /** The longest idle time it may give a machine, in minutes. */
  maxTtlMinutes: integer('max_ttl_minutes'),
  /** The network modes it may ask for, as JSON (null: any). */
  networkModes: text('network_modes'),
  updatedAt: text('updated_at').notNull(),
})

export const ACCESS_MIGRATIONS = [
  'create table if not exists key_policies (key_name text primary key, name_prefix text, max_machines integer, max_ttl_minutes integer, network_modes text, updated_at text not null)',
] as const

export type KeyPolicyRow = typeof keyPolicies.$inferSelect
