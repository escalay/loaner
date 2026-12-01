/**
 * The Node and pnpm an app asks for, read from its files: a pin (`.node-version`, `.nvmrc`, `.tool-versions`, Volta,
 * `devEngines`) or `engines.node`, and the pnpm its lockfile was written by. The machine's own Node 26 and pnpm 12 are
 * kept whenever they fit; otherwise `TOOLS_MJS` puts the asked versions in `TOOLS` on the machine, and every command
 * after it finds them first on its PATH.
 */

/** Where the asked Node and pnpm go on the machine; `TOOLS_PATH` puts them first for a command. */
export const TOOLS = '/home/user/.loaner/tools'
export const TOOLS_MJS_PATH = '/home/user/.loaner/tools.mjs'
export const TOOLS_PATH = `export PATH="${TOOLS}/bin:$PATH"`

export interface Toolchain {
  /** A Node version or range the app asks for, and the file that asks; null keeps the machine's Node. */
  node: { spec: string; from: string } | null
  /** A pnpm to install (`pnpm@8`) for a lockfile the machine's pnpm can't read; null keeps it. */
  pnpm: string | null
}

export interface VersionFiles {
  '.node-version'?: string
  '.nvmrc'?: string
  '.tool-versions'?: string
  /** The first lines of pnpm-lock.yaml. */
  'pnpm-lock.yaml'?: string
}

export interface ToolchainPackageJson {
  engines?: Record<string, string>
  volta?: Record<string, string>
  devEngines?: { runtime?: { name?: string; version?: string } | { name?: string; version?: string }[] }
  packageManager?: string
}

/** A version as a file writes it: comments and a leading v dropped; nothing for "use whatever is there". */
const cleaned = (value: string | undefined) => {
  const line = value
    ?.split('\n')
    .map((one) => one.replace(/#.*/, '').trim())
    .find(Boolean)
  if (!line || ['node', 'latest', 'current', 'stable', 'system', '*'].includes(line.toLowerCase())) return null
  return line.replace(/^v(?=\d)/, '')
}

/** The Node an app asks for: the first pin found, else engines.node. */
const nodeOf = (pkg: ToolchainPackageJson | null, files: VersionFiles): Toolchain['node'] => {
  const tool = files['.tool-versions']
    ?.split('\n')
    .map((line) => line.trim().split(/\s+/))
    .find(([name]) => name === 'nodejs' || name === 'node')?.[1]
  const runtimes = pkg?.devEngines?.runtime
  const devEngine = (Array.isArray(runtimes) ? runtimes : runtimes ? [runtimes] : []).find(
    (one) => one.name === 'node',
  )?.version
  const asked: [string | undefined, string][] = [
    [files['.node-version'], '.node-version'],
    [files['.nvmrc'], '.nvmrc'],
    [tool, '.tool-versions'],
    [pkg?.volta?.node, 'package.json volta.node'],
    [devEngine, 'package.json devEngines.runtime'],
    [pkg?.engines?.node, 'package.json engines.node'],
  ]
  for (const [value, from] of asked) {
    const spec = cleaned(value)
    if (spec) return { spec, from }
  }
  return null
}

/**
 * The pnpm a lockfile needs when the machine's (12) can't read it: lockfiles before 9.0 were written by pnpm 8 and
 * older. A `packageManager` pin needs nothing here: pnpm switches to that version itself.
 */
const pnpmOf = (pkg: ToolchainPackageJson | null, lockfile: string | undefined) => {
  if (lockfile === undefined || pkg?.packageManager?.startsWith('pnpm@')) return null
  const version = Number(/lockfileVersion:\s*['"]?([\d.]+)/.exec(lockfile)?.[1])
  if (!version || version >= 9) return null
  if (version >= 6) return 'pnpm@8'
  if (version >= 5.4) return 'pnpm@7'
  return 'pnpm@6'
}

export const toolchainOf = (pkg: ToolchainPackageJson | null, files: VersionFiles): Toolchain => ({
  node: nodeOf(pkg, files),
  pnpm: pnpmOf(pkg, files['pnpm-lock.yaml']),
})

/** The environment `TOOLS_MJS` reads its asks from (never the command line, which a command's record keeps). */
export const toolchainEnv = (toolchain: Toolchain): Record<string, string> => ({
  ...(toolchain.node ? { LOANER_NODE: toolchain.node.spec, LOANER_NODE_FROM: toolchain.node.from } : {}),
  ...(toolchain.pnpm ? { LOANER_PNPM: toolchain.pnpm } : {}),
})

/**
 * Run with the machine's Node before the install: keeps it when it satisfies LOANER_NODE, else downloads the newest
 * release that does from nodejs.org (checked against its SHASUMS256.txt) into LOANER_TOOLS; then installs LOANER_PNPM
 * there with that Node's npm. Prints what each command after it will use, or why it can't.
 */
export const TOOLS_MJS = `import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const tools = process.env.LOANER_TOOLS ?? ${JSON.stringify(TOOLS)}
const dist = (process.env.LOANER_NODE_DIST ?? 'https://nodejs.org/dist').replace(/\\/$/, '')
const spec = process.env.LOANER_NODE
const from = process.env.LOANER_NODE_FROM ?? 'the app'
const fail = (message) => {
  console.error(message)
  process.exit(1)
}
const path = \`\${join(tools, 'bin')}:\${process.env.PATH}\`
mkdirSync(join(tools, 'bin'), { recursive: true })

if (spec) {
  let semver
  try {
    const root = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim()
    semver = createRequire(join(root, 'npm', 'package.json'))('semver')
  } catch {
    fail('Choosing the Node version needs npm (its semver) on the machine, and there is none.')
  }
  const platform = { x64: 'linux-x64', arm64: 'linux-arm64' }[process.arch]
  if (!platform) fail(\`No Node builds for this machine's architecture (\${process.arch}).\`)
  const index = await fetch(\`\${dist}/index.json\`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(\`\${r.status}\`))))
    .catch((error) => fail(\`Reading the Node releases at \${dist}/index.json failed (\${error.message}).\`))
  const releases = index.filter((one) => one.files.includes(platform))
  const lts = /^lts(?:\\/(.+))?$/i.exec(spec)
  let range
  if (lts) {
    const name = lts[1] && lts[1] !== '*' ? lts[1].toLowerCase() : null
    const newest = releases.find((one) => one.lts && (!name || String(one.lts).toLowerCase() === name))
    if (!newest) fail(\`\${from} asks for Node \${spec}, which names no long-term release.\`)
    range = \`\${semver.major(newest.version)}.x\`
  } else {
    range = semver.validRange(spec)
    if (!range) fail(\`\${from} asks for Node "\${spec}", which isn't a version or a range.\`)
  }
  if (semver.satisfies(process.version, range)) {
    console.log(\`Node \${process.version} (\${from} asks for \${spec}).\`)
  } else {
    const target = semver.maxSatisfying(releases.map((one) => one.version), range)
    if (!target) fail(\`\${from} asks for Node \${spec}, and no Node release for \${platform} matches it.\`)
    const file = \`node-\${target}-\${platform}.tar.gz\`
    console.log(\`Installing Node \${target} (\${from} asks for \${spec}; this machine has \${process.version}).\`)
    const sums = await fetch(\`\${dist}/\${target}/SHASUMS256.txt\`).then((r) => (r.ok ? r.text() : ''))
    const sum = sums.split('\\n').find((line) => line.endsWith(\` \${file}\`))?.split(/\\s+/)[0]
    const tarball = await fetch(\`\${dist}/\${target}/\${file}\`).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(\`\${r.status}\`))))
      .catch((error) => fail(\`Downloading \${dist}/\${target}/\${file} failed (\${error.message}).\`))
    const bytes = Buffer.from(tarball)
    if (!sum || createHash('sha256').update(bytes).digest('hex') !== sum) fail(\`\${file} doesn't match its SHASUMS256.txt.\`)
    const saved = join(tools, file)
    writeFileSync(saved, bytes)
    const unpacked = spawnSync('tar', ['-xzf', saved, '-C', tools, '--strip-components=1'], { stdio: 'inherit' })
    rmSync(saved, { force: true })
    if (unpacked.status !== 0) fail(\`Unpacking \${file} failed.\`)
  }
}

if (process.env.LOANER_PNPM) {
  console.log(\`Installing \${process.env.LOANER_PNPM}: this pnpm-lock.yaml was written by an older pnpm than the machine's.\`)
  const installed = spawnSync('npm', ['install', '-g', '--prefix', tools, '--no-fund', '--no-audit', process.env.LOANER_PNPM], {
    stdio: 'inherit',
    env: { ...process.env, PATH: path },
  })
  if (installed.status !== 0) fail(\`Installing \${process.env.LOANER_PNPM} failed.\`)
}

const version = (bin) => spawnSync(bin, ['-v'], { encoding: 'utf8', env: { ...process.env, PATH: path } }).stdout?.trim() || 'none'
console.log(\`Using Node \${version('node')}, npm \${version('npm')}, pnpm \${version('pnpm')}.\`)
`
