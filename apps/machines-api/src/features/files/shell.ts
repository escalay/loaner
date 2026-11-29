/** How the files routes reach a machine: one `sh -c` per call, paths and patterns passed as arguments, never typed in. */
import { ProblemError } from '../../kit/index.js'
import type { Kernel } from '../machines/kernel.js'

/** Expands a leading ~ to $HOME, then runs the rest with the path in $p (and any further arguments in $2…). */
const withPath = (script: string) => `p="$1"; case "$p" in "~"|"~/"*) p="$HOME\${p#\\~}";; esac; ${script}`

export const run = (
  kernel: Kernel,
  script: string,
  path: string,
  { input, args = [] }: { input?: string | Uint8Array; args?: string[] } = {},
) =>
  kernel.exec('/bin/sh', ['-c', withPath(script), 'sh', path, ...args], {
    encoding: 'buffer',
    ...(input === undefined ? {} : { input }),
  })

export const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

export const fail = (path: string, stderr: Uint8Array, exitCode: number | null): never => {
  const message = text(stderr).trim()
  if (exitCode === 21) throw new ProblemError('bad_request', { detail: `${path} is a folder: list_dir reads it.` })
  if (/no such file|not found|cannot access/i.test(message))
    throw new ProblemError('not_found', {
      detail: `No ${path} on this machine: ${message}. list_dir shows what is there.`,
    })
  throw new ProblemError('bad_request', { detail: `${path}: ${message || `failed (exit ${exitCode})`}` })
}

export const isText = (bytes: Uint8Array) => {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return !bytes.includes(0)
  } catch {
    return false
  }
}

/** Writes bytes to a path, making its folders: the full path it wrote. */
export const writeBytes = async (kernel: Kernel, path: string, bytes: Uint8Array) => {
  const r = await run(kernel, 'mkdir -p -- "$(dirname -- "$p")" && cat > "$p" && printf %s "$p"', path, {
    input: bytes,
  })
  if (r.exitCode !== 0) fail(path, r.stderr, r.exitCode)
  return text(r.stdout)
}

/**
 * Replaces a file with new bytes through a temporary file beside it, keeping its mode, so a reader never sees half a
 * file: the full path.
 */
export const replaceBytes = async (kernel: Kernel, path: string, bytes: Uint8Array) => {
  const script =
    't="$p.edit.$$"; mode=$(stat -c %a -- "$p") && cat > "$t" && chmod "$mode" "$t" && mv -f -- "$t" "$p" && printf %s "$p" || { rm -f -- "$t"; exit 1; }'
  const r = await run(kernel, script, path, { input: bytes })
  if (r.exitCode !== 0) fail(path, r.stderr, r.exitCode)
  return text(r.stdout)
}

export const sha256 = async (bytes: Uint8Array) =>
  Buffer.from(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))).toString('hex')
