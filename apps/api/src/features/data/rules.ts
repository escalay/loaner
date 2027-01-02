/**
 * Who may read and write where. A rule names the least a person must be allowed at a path and everything under it; a
 * deeper rule wins. `{self}` at a rule's end is each person's own part: theirs alone, unless a rule right above it
 * opens it to others. Pure: no database.
 *
 * With no rules, everyone who can open the artifact reads, invited people write, and `data/users/<their id>/` is
 * private to each of them.
 */
import { ProblemError } from '../../kit/index.js'
import { isPath } from './paths.js'

/** What a person may do: `view` (anyone with the URL), `write` (invited), `admin` (its owner, and co-owners). */
export const PERSON_LEVELS = ['view', 'write', 'admin'] as const
export type PersonLevel = (typeof PERSON_LEVELS)[number]
/**
 * What a rule may ask for. `creator`, for writing: anyone invited may make a document, and only whoever made it, or an
 * admin, may change it. `self` is a level nobody holds, so only the person whose part it is passes.
 */
export const RULE_LEVELS = [...PERSON_LEVELS, 'creator', 'self'] as const
export type RuleLevel = (typeof RULE_LEVELS)[number]

export interface Rule {
  path: string
  read?: RuleLevel
  write?: RuleLevel
}

export interface Viewer {
  /** Null for someone who only has the URL. */
  id: string | null
  level: PersonLevel
}

const SELF = '/{self}'
const RANK: Record<RuleLevel, number> = { view: 0, write: 1, creator: 1.5, admin: 2, self: 3 }
const OWN_PART: Rule = { path: `data/users${SELF}` }
const ROOT = { read: 'view', write: 'write' } as const
export const MAX_RULES = 64

const under = (path: string, top: string) => top === '' || path === top || path.startsWith(`${top}/`)
const isSelf = (rule: Rule) => rule.path.endsWith(SELF)
const topOf = (rule: Rule) => rule.path.slice(0, -SELF.length)

/** The rules as given, or a 400 that says which one can't be and why. */
export const checkRules = (rules: Rule[]): Rule[] => {
  const refuse = (rule: Rule, why: string) =>
    new ProblemError('bad_request', { detail: `The rule for "${rule.path}" ${why}` })
  const seen = new Set<string>()
  for (const rule of rules) {
    const plain = isSelf(rule) ? topOf(rule) : rule.path
    if ((plain !== '' || isSelf(rule)) && !isPath(plain))
      throw refuse(
        rule,
        'needs a path like "votes", "votes/{self}", or "" for everything. {self} goes at the end only, and there are no other placeholders: a rule holds for everything under its path.',
      )
    if (seen.has(rule.path)) throw refuse(rule, 'is there twice.')
    seen.add(rule.path)
    if (rule.read === undefined && rule.write === undefined && !isSelf(rule))
      throw refuse(rule, 'sets neither read nor write.')
    if (rule.read === 'creator') throw refuse(rule, 'can use "creator" for write only.')
    if (isSelf(rule) && rule.write === 'creator')
      throw refuse(rule, 'already belongs to one person: use write or admin.')
    if (rule.read && rule.write && RANK[rule.read] > RANK[rule.write])
      throw refuse(rule, 'lets people write what they can’t read: raise write or lower read.')
    if (isSelf(rule) && (rule.read === 'self' || rule.write === 'self'))
      throw refuse(rule, 'already means the person themselves: use view, write or admin.')
    const own = rules.find((other) => isSelf(other) && topOf(other) === rule.path)
    if (!isSelf(rule) && own && (!rule.read || !rule.write))
      throw refuse(rule, `must set both read and write, since "${own.path}" builds on it.`)
    if (!isSelf(rule) && !own && (rule.read === 'self' || rule.write === 'self'))
      throw refuse(rule, `uses "self", which needs a rule for "${rule.path}${SELF}" too.`)
    const above = rules.find(
      (other) => isSelf(other) && other !== rule && under(plain, topOf(other)) && plain !== topOf(other),
    )
    if (above) throw refuse(rule, `is inside "${above.path}", where each part belongs to one person.`)
  }
  return rules
}

const levelsAt = (rules: Rule[], path: string) =>
  rules
    .filter((rule) => !isSelf(rule) && under(path, rule.path))
    .sort((a, b) => a.path.length - b.path.length)
    .reduce<{ read: RuleLevel; write: RuleLevel }>(
      (levels, rule) => ({ read: rule.read ?? levels.read, write: rule.write ?? levels.write }),
      ROOT,
    )

/**
 * What this person may do at a path. Someone who may write there may always read it. `creator` is who made the document
 * that is there: null when nobody known did, left out when there is none yet.
 */
export const accessTo = (rules: Rule[], viewer: Viewer, path: string, creator?: string | null) => {
  const holds = (level: RuleLevel) => RANK[viewer.level] >= RANK[level]
  const allowed = (levels: { read: RuleLevel; write: RuleLevel }) => ({
    read: holds(levels.read) || holds(levels.write),
    write:
      levels.write === 'creator'
        ? holds('admin') || (holds('write') && viewer.id !== null && (creator === undefined || creator === viewer.id))
        : holds(levels.write),
  })
  const selves = rules.some((rule) => rule.path === OWN_PART.path)
    ? rules.filter(isSelf)
    : [...rules.filter(isSelf), OWN_PART]
  const own = selves.find((rule) => path.startsWith(`${topOf(rule)}/`))
  if (!own) return allowed(levelsAt(rules, path))
  const top = topOf(own)
  const opened = rules.some((rule) => rule.path === top)
    ? allowed(levelsAt(rules, path))
    : { read: false, write: false }
  const person = path.slice(top.length + 1).split('/')[0]
  if (viewer.id === null || person !== viewer.id) return opened
  const around = levelsAt(rules, top).write
  const mine = allowed({ read: own.read ?? 'view', write: own.write ?? (around === 'self' ? 'write' : around) })
  return { read: mine.read || opened.read, write: mine.write || opened.write }
}
