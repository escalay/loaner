/**
 * Loaner's own templates, ready for the runtimes agents reach for: built at start when TEMPLATES_BUILTIN names them
 * (the release's compose file names `node`), seen by every key, deleted by none. A changed definition (a new release)
 * or a failed build is built again; a template someone made under the same name keeps it.
 */
import type { TemplatesRepo } from './repo.js'
import type { TemplateRow } from './schema.js'

/** Each built-in template's Dockerfile; its first line names it, so a copy in the database can be told from a user's. */
export const BUILTIN_TEMPLATES: Record<string, string> = {
  node: [
    "# Loaner's built-in node template: Node 26 with npm, pnpm, bun and git",
    'FROM node:26-trixie-slim',
    'RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*',
    'RUN npm install -g pnpm@12.23.0 bun@1.4.5 && npm cache clean --force',
  ].join('\n'),
  browser: [
    "# Loaner's built-in browser template: Chromium and Node 26, to open a page and look at it",
    'FROM node:26-trixie-slim',
    'RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-color-emoji && rm -rf /var/lib/apt/lists/*',
  ].join('\n'),
}

/** The built-in templates TEMPLATES_BUILTIN names, made or built again where they need it, each built in the background. */
export const ensureBuiltins = async ({
  names,
  repo,
  build,
  runtime,
}: {
  names: string[]
  repo: TemplatesRepo
  build: (row: TemplateRow) => Promise<void>
  /** The runtime that builds container templates here, or undefined where there is none. */
  runtime: string | undefined
}) => {
  if (!names.length) return
  if (runtime !== 'container') {
    console.error(
      `TEMPLATES_BUILTIN names ${names.join(', ')}, but this server runs no container machines: none is built.`,
    )
    return
  }
  for (const name of names) {
    const dockerfile = BUILTIN_TEMPLATES[name]
    if (!dockerfile) {
      console.error(
        `TEMPLATES_BUILTIN names "${name}"; the built-in templates are ${Object.keys(BUILTIN_TEMPLATES).join(', ')}.`,
      )
      continue
    }
    const existing = await repo.get(name)
    if (existing && !existing.builtin) {
      console.error(`A template named "${name}" was made on this server, so the built-in one isn't built.`)
      continue
    }
    // A ready copy of this definition stays; anything else (missing, changed, failed, cut short by a restart) builds
    if (existing?.status === 'ready' && existing.dockerfile === dockerfile) continue
    const row: TemplateRow = {
      name,
      image: null,
      dockerfile,
      status: 'building',
      error: null,
      distro: null,
      owner: null,
      runtime: 'container',
      memoryMiB: null,
      builtin: true,
      createdAt: new Date().toISOString(),
      readyAt: null,
    }
    if (existing) await repo.update(name, { ...row })
    else await repo.insert(row)
    void build(row)
  }
}
