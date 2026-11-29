import type { createEvents } from './events.js'
import type { Exec, WriteResult } from './machine.js'

const READ_LIMIT = 64 * 1024

/** Expands a leading ~ to $HOME, then runs the rest of the script with the path in $p. */
const withPath = (script: string) => `p="$1"; case "$p" in "~"|"~/"*) p="$HOME\${p#\\~}";; esac; ${script}`

const failed = (what: string, path: string, stderr: string) =>
  new Error(`${what} ${path} failed: ${stderr.trim() || 'unknown error'}`)

/** readFile, writeFile and listDir over vm.exec: exact bytes, nothing typed into a terminal. */
export const fileVerbs = (exec: Exec, events: ReturnType<typeof createEvents>, user?: string) => {
  const sh = (script: string, path: string, input?: string) =>
    exec('/bin/sh', ['-c', withPath(script), 'sh', path], { input, user })

  const readFile = async (path: string) => {
    const r = await sh(`head -c ${READ_LIMIT + 1} -- "$p"`, path)
    if (r.exitCode !== 0) throw failed('reading', path, r.stderr)
    return r.stdout.length > READ_LIMIT
      ? `${r.stdout.slice(0, READ_LIMIT)}\n[truncated at ${READ_LIMIT} bytes]`
      : r.stdout
  }

  const writeFile = async (path: string, content: string): Promise<WriteResult> => {
    const r = await sh('mkdir -p -- "$(dirname -- "$p")" && cat > "$p" && echo "$p"', path, content)
    if (r.exitCode !== 0) throw failed('writing', path, r.stderr)
    const bytes = new TextEncoder().encode(content).length
    const written = { path: r.stdout.trim() || path, bytes }
    events.emit({ type: 'file.write', ...written })
    return written
  }

  const listDir = async (path: string) => {
    const r = await sh('ls -la -- "$p"', path)
    if (r.exitCode !== 0) throw failed('listing', path, r.stderr)
    return r.stdout
  }

  return { readFile, writeFile, listDir }
}
