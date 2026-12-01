/**
 * How to install, build and start an app, read from its files: `loaner.json` first, then what its `package.json`
 * and lockfile say. Pure: the files are read on the machine, the deciding is here.
 */

export interface LoanerJson {
  install?: string
  build?: string
  start?: string
  /** A built folder to serve as it is, instead of a start command (a static site). */
  static?: string
  port?: number
}

export interface Plan {
  /** What it was taken to be, for the card: `next`, `astro`, `vite`, `node`, `static` or `loaner.json`. */
  framework: string
  install: string | null
  build: string | null
  /** The start command, or null when a folder is served as it is (`staticDir`). */
  start: string | null
  staticDir: string | null
  port: number
}

export interface Project {
  packageJson: {
    scripts?: Record<string, string>
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  } | null
  /** File names at the top of the app's folder. */
  files: string[]
  loanerJson: LoanerJson | null
}

const PORT = 3000

/** The package manager its lockfile names, and how it runs a script and a package's own binary. */
const managerOf = (files: string[]) => {
  if (files.includes('pnpm-lock.yaml'))
    return { install: 'pnpm install --frozen-lockfile', run: 'pnpm run', exec: 'pnpm exec' }
  if (files.includes('bun.lock') || files.includes('bun.lockb'))
    return { install: 'bun install --frozen-lockfile', run: 'bun run', exec: 'bunx' }
  if (files.includes('package-lock.json')) return { install: 'npm ci', run: 'npm run', exec: 'npx' }
  return { install: 'npm install', run: 'npm run', exec: 'npx' }
}

/** The plan, or why there is none (a sentence that says what to add). */
export const planOf = ({ packageJson, files, loanerJson }: Project): Plan | { problem: string } => {
  const manager = managerOf(files)
  const scripts = packageJson?.scripts ?? {}
  const has = (name: string) => Boolean(packageJson?.dependencies?.[name] ?? packageJson?.devDependencies?.[name])
  const install = packageJson ? manager.install : null
  const build = scripts.build ? `${manager.run} build` : null

  if (loanerJson) {
    const staticDir = loanerJson.static ?? null
    if (!loanerJson.start && !staticDir)
      return { problem: 'loaner.json needs `start` (a command that serves on $PORT) or `static` (a folder to serve).' }
    return {
      framework: 'loaner.json',
      install: loanerJson.install ?? install,
      build: loanerJson.build ?? build,
      start: loanerJson.start ?? null,
      staticDir,
      port: loanerJson.port ?? PORT,
    }
  }
  if (!packageJson) {
    if (files.includes('index.html'))
      return { framework: 'static', install: null, build: null, start: null, staticDir: '.', port: PORT }
    return {
      problem:
        'There is no package.json, index.html or loaner.json at the top of the folder: add a loaner.json with `start` or `static`.',
    }
  }
  if (has('next'))
    return {
      framework: 'next',
      install,
      build: build ?? `${manager.exec} next build`,
      start: `${manager.exec} next start -H 0.0.0.0 -p $PORT`,
      staticDir: null,
      port: PORT,
    }
  // Astro builds a server (dist/server/entry.mjs) or a static site (dist/): which one shows only after the build
  if (has('astro'))
    return {
      framework: 'astro',
      install,
      build: build ?? `${manager.exec} astro build`,
      start:
        'if [ -f dist/server/entry.mjs ]; then exec node dist/server/entry.mjs; else exec node "$LOANER_SERVE" dist; fi',
      staticDir: null,
      port: PORT,
    }
  // A Vite app builds to dist/, served as files: its own preview server refuses hosts it doesn't know
  if (has('vite') && !scripts.start)
    return {
      framework: 'vite',
      install,
      build: build ?? `${manager.exec} vite build`,
      start: null,
      staticDir: 'dist',
      port: PORT,
    }
  if (scripts.start)
    return { framework: 'node', install, build, start: `${manager.run} start`, staticDir: null, port: PORT }
  if (files.includes('index.html'))
    return { framework: 'static', install, build, start: null, staticDir: '.', port: PORT }
  return {
    problem:
      'package.json has no start script, and no framework Loaner knows (Next.js, Astro, Vite): add a "start" script that serves on $PORT, or a loaner.json.',
  }
}

/** A small file server for a built folder, written into the machine: `node serve.mjs <folder>`, on $PORT. */
export const SERVE_MJS = `import { createServer } from 'node:http'
import { createReadStream, statSync } from 'node:fs'
import { extname, join, normalize, resolve } from 'node:path'

const root = resolve(process.argv[2] ?? '.')
const port = Number(process.env.PORT ?? 3000)
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm', '.map': 'application/json' }
const fileOf = (path) => {
  try {
    const stat = statSync(path)
    if (stat.isFile()) return path
    if (stat.isDirectory()) return fileOf(join(path, 'index.html'))
  } catch {}
  return null
}
createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname))
  const asked = join(root, path)
  // Dot files (.git, .env) are never served; .well-known is
  const hidden = path.split('/').some((part) => part.startsWith('.') && part !== '.well-known')
  if (!asked.startsWith(root) || hidden) return res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found')
  const file = fileOf(asked) ?? fileOf(asked + '.html')
  // A site with its own 404 page (Astro, Next's export, most generators) shows it, with the status a missing page has
  const missing = file ? null : fileOf(join(root, '404.html'))
  if (missing) {
    res.writeHead(404, { 'content-type': types['.html'] })
    return createReadStream(missing).pipe(res)
  }
  // A single-page app's routes: anything else not a file gets its index.html
  const page = file ?? (extname(path) ? null : fileOf(join(root, 'index.html')))
  if (!page) return res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found')
  res.writeHead(200, { 'content-type': types[extname(page)] ?? 'application/octet-stream' })
  createReadStream(page).pipe(res)
}).listen(port, '0.0.0.0')
`
