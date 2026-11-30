/**
 * A template for wasm machines, read from what the container runtime takes: a Dockerfile `FROM debian` or
 * `FROM alpine` (any tag: the distro is this runtime's own), then `RUN` lines run as root and `ENV` kept for every
 * command, or an image that is one of those distros. Anything else is refused with the reason.
 */
import type { TemplateSource } from '../index.js'

export interface Recipe {
  distro: 'debian' | 'alpine'
  run: string[]
  env: Record<string, string>
}

const DISTRO = /^(?:docker\.io\/)?(?:library\/)?(debian|alpine)(?::[\w.-]+)?$/

const distroOf = (image: string) => {
  const distro = DISTRO.exec(image.trim())?.[1] as Recipe['distro'] | undefined
  if (!distro)
    throw new Error(
      `A wasm template starts FROM debian or FROM alpine (this runtime's own Linux), not ${image}: install what ${image} has with RUN lines, or make it a container template (runtime "container").`,
    )
  return distro
}

/** `ENV A=1 B="two words"` or the old `ENV A 1`, as name and value pairs. */
const envOf = (rest: string): [string, string][] => {
  if (!rest.includes('=')) {
    const [name, ...value] = rest.split(/\s+/)
    return [[name!, value.join(' ')]]
  }
  return [...rest.matchAll(/([A-Za-z_][A-Za-z0-9_]*)=("([^"]*)"|'([^']*)'|\S*)/g)].map((match) => [
    match[1]!,
    match[3] ?? match[4] ?? match[2]!,
  ])
}

/** `RUN ["a", "b"]` (exec form) as one shell line; the shell form as it is. */
const runOf = (rest: string) => (rest.startsWith('[') ? (JSON.parse(rest) as string[]).join(' ') : rest)

export const recipeOf = (source: TemplateSource): Recipe => {
  if (source.image) return { distro: distroOf(source.image), run: [], env: {} }
  const lines = (source.dockerfile ?? '')
    .replace(/\\\r?\n/g, ' ')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
  const recipe: Recipe = { distro: 'debian', run: [], env: {} }
  let from = false
  for (const line of lines) {
    const [instruction = '', ...words] = line.split(/\s+/)
    const rest = words.join(' ')
    switch (instruction.toUpperCase()) {
      case 'FROM':
        if (from) throw new Error('A wasm template has one FROM: several stages need the container runtime.')
        recipe.distro = distroOf(rest.split(/\s+/)[0]!)
        from = true
        break
      case 'RUN':
        recipe.run.push(runOf(rest))
        break
      case 'ENV':
        for (const [name, value] of envOf(rest)) recipe.env[name] = value
        break
      default:
        throw new Error(
          `A wasm template takes FROM, RUN and ENV; ${instruction.toUpperCase()} needs the container runtime.`,
        )
    }
  }
  if (!from) throw new Error('A Dockerfile starts with FROM debian or FROM alpine.')
  return recipe
}
