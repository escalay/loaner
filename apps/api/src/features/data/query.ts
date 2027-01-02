/** Filtering and sorting documents by their top-level fields. Pure. */
export const OPERATORS = ['==', '!=', '<', '<=', '>', '>=', 'in', 'not-in', 'array-contains'] as const
export type Operator = (typeof OPERATORS)[number]

export interface Filter {
  field: string
  op: Operator
  value: unknown
}
export interface Order {
  field: string
  direction: 'asc' | 'desc'
}
type Fields = Record<string, unknown>

/** Equal as JSON, whatever order their keys came in. */
const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => same((a as Fields)[key], (b as Fields)[key]))
}

const comparable = (a: unknown, b: unknown) =>
  typeof a === typeof b && (typeof a === 'number' || typeof a === 'string' || typeof a === 'boolean')
const compare = (a: unknown, b: unknown) => ((a as string) < (b as string) ? -1 : (a as string) > (b as string) ? 1 : 0)

const TESTS: Record<Operator, (found: unknown, value: unknown) => boolean> = {
  '==': same,
  '!=': (found, value) => found !== undefined && !same(found, value),
  '<': (found, value) => comparable(found, value) && compare(found, value) < 0,
  '<=': (found, value) => comparable(found, value) && compare(found, value) <= 0,
  '>': (found, value) => comparable(found, value) && compare(found, value) > 0,
  '>=': (found, value) => comparable(found, value) && compare(found, value) >= 0,
  in: (found, value) => Array.isArray(value) && value.some((one) => same(found, one)),
  'not-in': (found, value) => found !== undefined && Array.isArray(value) && !value.some((one) => same(found, one)),
  'array-contains': (found, value) => Array.isArray(found) && found.some((one) => same(one, value)),
}

export const matches = (data: Fields, where: Filter[]) =>
  where.every(({ field, op, value }) => TESTS[op](data[field], value))

/** Sorted by a field, documents without it last, ties by id so the order never changes between reads. */
export const sorted = <Doc extends { id: string; data: Fields }>(docs: Doc[], order?: Order) => {
  if (!order) return docs
  const way = order.direction === 'desc' ? -1 : 1
  return [...docs].sort((a, b) => {
    const [left, right] = [a.data[order.field], b.data[order.field]]
    if (left === undefined || right === undefined)
      return left === right ? compare(a.id, b.id) : left === undefined ? 1 : -1
    const byType = comparable(left, right) ? 0 : compare(typeof left, typeof right)
    return (byType || compare(left, right)) * way || compare(a.id, b.id)
  })
}
