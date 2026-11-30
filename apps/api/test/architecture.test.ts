/**
 * The layers, held in place: `kit/` (the house standard) → `features/` (the product) → `drivers/` (the compute).
 * Features reach a driver only through `drivers/index.ts` and `drivers/policy.ts`; a driver knows nothing above it;
 * only `app.ts` (and tests, which wire their own) names a concrete driver; and each compute package (unkernel, ws,
 * dockerode) is imported by its own driver only.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { describe, expect, it } from 'vitest'

interface Source {
  /** Its path under src/, with forward slashes. */
  path: string
  text: string
}

const SEAM = new Set(['drivers/index.ts', 'drivers/policy.ts'])
/** Each compute package, and the one driver that may import it. */
const COMPUTE_PACKAGES: [RegExp, string][] = [
  [/^(unkernel|ws)(\/|$)/, 'unkernel'],
  [/^dockerode(\/|$)/, 'docker'],
]
const ownerOf = (specifier: string) => COMPUTE_PACKAGES.find(([pattern]) => pattern.test(specifier))?.[1]

const importsOf = (text: string) =>
  [...text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((found) => found[1]!)

const resolve = (from: string, specifier: string) =>
  specifier.startsWith('.') ? normalize(join(dirname(from), specifier)).replace(/\.js$/, '.ts') : specifier

const driverOf = (path: string) => /^drivers\/([^/]+)\//.exec(path)?.[1]

/** Every import that crosses a layer the wrong way, as `file → import: why`. */
const breaches = (sources: Source[]) =>
  sources.flatMap(({ path, text }) =>
    importsOf(text).flatMap((specifier) => {
      const target = resolve(path, specifier)
      const why =
        ownerOf(specifier) && driverOf(path) !== ownerOf(specifier)
          ? `only drivers/${ownerOf(specifier)}/ may import it`
          : path.startsWith('drivers/') && /^(features\/|kit\/|app\.ts$)/.test(target)
            ? 'a driver knows nothing above it'
            : driverOf(path) && driverOf(target) && driverOf(path) !== driverOf(target)
              ? 'a driver never imports another driver'
              : !path.startsWith('drivers/') && driverOf(target) && path !== 'app.ts' && !path.endsWith('.test.ts')
                ? 'only app.ts names a concrete driver'
                : !path.startsWith('drivers/') &&
                    target.startsWith('drivers/') &&
                    !driverOf(target) &&
                    !SEAM.has(target)
                  ? 'features use drivers/index.ts and drivers/policy.ts only'
                  : undefined
      return why ? [`${path} → ${specifier}: ${why}`] : []
    }),
  )

const src = new URL('../src/', import.meta.url)
const tree = readdirSync(src, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
  .map((entry) => join(entry.parentPath, entry.name).slice(src.pathname.length).split('\\').join('/'))
  .filter((path) => !path.startsWith('kit/'))
  .map((path) => ({ path, text: readFileSync(new URL(path, src), 'utf8') }))

describe('layers', () => {
  it('holds in this tree', () => {
    expect(tree.length).toBeGreaterThan(20)
    expect(breaches(tree)).toEqual([])
  })

  it.each([
    ['features/ports/index.ts', "import { createKernel } from 'unkernel/node'", 'only drivers/unkernel/'],
    ['features/network/network.ts', "import { WebSocketServer } from 'ws'", 'only drivers/unkernel/'],
    ['drivers/unkernel/driver.ts', "import Docker from 'dockerode'", 'only drivers/docker/'],
    ['features/machines/pool.ts', "import { startWispServer } from '../../drivers/unkernel/wisp.js'", 'only app.ts'],
    ['drivers/policy.ts', "import { ProblemError } from '../kit/index.js'", 'knows nothing above it'],
    ['drivers/unkernel/driver.ts', "import type { Network } from '../../features/network/network.js'", 'above it'],
    ['drivers/docker/driver.ts', "import { DISTROS } from '../unkernel/driver.js'", 'another driver'],
    ['features/files/shell.ts', "import { describeDriver } from '../../drivers/contract.js'", 'index.ts and'],
  ])('refuses %s importing the wrong layer', (path, text, why) => {
    expect(breaches([{ path, text }])).toEqual([expect.stringContaining(why)])
  })

  it('lets app.ts name a driver and features use the seam', () => {
    expect(
      breaches([
        { path: 'app.ts', text: "import { unkernelDriver } from './drivers/unkernel/driver.js'" },
        { path: 'features/machines/pool.ts', text: "import type { Driver } from '../../drivers/index.js'" },
        { path: 'drivers/unkernel/driver.ts', text: "import { decide } from '../policy.js'\nimport 'unkernel/node'" },
      ]),
    ).toEqual([])
  })
})
