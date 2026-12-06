/** The files routes' handlers: request → a script on the machine (bytes over exec) → HAL answer. */
import type { RouteHandler } from '@hono/zod-openapi'
import { linksOf, originOf, pathWith, ProblemError } from '../../kit/index.js'
import type { Access } from '../access/access.js'
import type { MachinePool } from '../machines/pool.js'
import { applyEdit, snippetsOf } from './edit.js'
import { MAX_ARCHIVE_BYTES, MAX_FILE_BYTES, type routes } from './routes.js'
import { fail, isText, replaceBytes, run, sha256, text, writeBytes } from './shell.js'

type Routes = typeof routes
export const MAX_ENTRIES = 1000
const MAX_LINE_CHARS = 300
const BATCH_AT_ONCE = 4

const TYPES: Record<string, 'file' | 'dir' | 'link'> = {
  'regular file': 'file',
  'regular empty file': 'file',
  directory: 'dir',
  'symbolic link': 'link',
}

const base = (id: string) => `/api/v1/machines/${id}`
const quote = (etag: string) => `"${etag}"`

export const filesHandlers = (machines: MachinePool, access: Access) => {
  const read: RouteHandler<Routes['read']> = async (c) => {
    const { id } = c.req.valid('param')
    const { path, lines } = c.req.valid('query')
    const guest = await machines.guestOf(id)
    // stderr: the full path, the whole file's SHA-256 and its line count; stdout: the bytes (or the lines) asked for
    const [first = 1, last] = (lines ?? '').split('-').map((n) => (n ? Number(n) : undefined))
    const body = lines
      ? `sed -n '${first},${last ?? '$'}p' -- "$p" | head -c ${MAX_FILE_BYTES + 1}`
      : `head -c ${MAX_FILE_BYTES + 1} -- "$p"`
    const r = await run(
      guest,
      `[ -d "$p" ] && { echo "is a folder" >&2; exit 21; }; [ -e "$p" ] || { echo "no such file" >&2; exit 2; }; printf '%s\\n' "$p" >&2; sha256sum < "$p" | cut -d' ' -f1 >&2; wc -l < "$p" >&2; ${body}`,
      path,
    )
    if (r.exitCode !== 0) fail(path, r.stderr, r.exitCode)
    const [full = path, etag = '', count = '0'] = text(r.stderr).trim().split('\n')
    const bytes = r.stdout.subarray(0, MAX_FILE_BYTES)
    const plain = isText(bytes)
    c.header('etag', quote(etag))
    return c.json(
      {
        path: full,
        content: plain ? text(bytes) : Buffer.from(bytes).toString('base64'),
        encoding: plain ? ('utf8' as const) : ('base64' as const),
        bytes: bytes.length,
        truncated: r.stdout.length > MAX_FILE_BYTES,
        ...(lines ? { startLine: first, totalLines: Number(count) } : {}),
        etag,
        _links: linksOf(originOf(c), {
          self: pathWith(`${base(id)}/files`, { path: full, lines }),
          dir: pathWith(`${base(id)}/dir`, { path: full.replace(/\/[^/]*$/, '') || '/' }),
          machine: base(id),
        }),
      },
      200,
    )
  }

  const write: RouteHandler<Routes['write']> = async (c) => {
    const { id } = c.req.valid('param')
    const { path } = c.req.valid('query')
    const { content, encoding = 'utf8' } = c.req.valid('json')
    const bytes =
      encoding === 'base64' ? new Uint8Array(Buffer.from(content, 'base64')) : new TextEncoder().encode(content)
    const full = await writeBytes(await machines.guestOf(id), path, bytes)
    return c.json(
      {
        path: full,
        bytes: bytes.length,
        _links: linksOf(originOf(c), { self: pathWith(`${base(id)}/files`, { path: full }), machine: base(id) }),
      },
      200,
    )
  }

  const edit: RouteHandler<Routes['edit']> = async (c) => {
    const { id } = c.req.valid('param')
    const { path } = c.req.valid('query')
    const ifMatch = c.req.valid('header')['if-match']?.replace(/^W\//, '').replaceAll('"', '')
    const guest = await machines.guestOf(id)
    const r = await run(
      guest,
      `[ -d "$p" ] && { echo "is a folder" >&2; exit 21; }; printf '%s\\n' "$p" >&2; head -c ${MAX_FILE_BYTES + 1} -- "$p"`,
      path,
    )
    if (r.exitCode !== 0) fail(path, r.stderr, r.exitCode)
    const full = text(r.stderr).trim().split('\n')[0] ?? path
    if (r.stdout.length > MAX_FILE_BYTES)
      throw new ProblemError('payload_too_large', {
        detail: `${full} is over ${MAX_FILE_BYTES} bytes: edit it with a command (sed, a script) instead.`,
      })
    if (!isText(r.stdout))
      throw new ProblemError('bad_request', { detail: `${full} is not a text file; write_file replaces it whole.` })
    if (ifMatch && ifMatch !== (await sha256(r.stdout)))
      throw new ProblemError('conflict', {
        detail: `${full} changed since you read it (its etag is no longer ${ifMatch}). Read it again, then edit.`,
      })
    const request = c.req.valid('json')
    const result = applyEdit(text(r.stdout), request)
    const bytes = new TextEncoder().encode(result.content)
    await replaceBytes(guest, full, bytes)
    const etag = await sha256(bytes)
    c.header('etag', quote(etag))
    return c.json(
      {
        ok: true as const,
        applied: 'edits' in request && request.edits ? request.edits.length : 1,
        replacements: result.changed.length,
        path: full,
        bytes: bytes.length,
        etag,
        snippets: snippetsOf(result.content, result.changed),
        _links: linksOf(originOf(c), { self: pathWith(`${base(id)}/files`, { path: full }), machine: base(id) }),
      },
      200,
    )
  }

  const search: RouteHandler<Routes['search']> = async (c) => {
    const { id } = c.req.valid('param')
    const { path, pattern, glob, ignoreCase, all, limit = 100 } = c.req.valid('query')
    if (!pattern && !glob)
      throw new ProblemError('bad_request', {
        detail: 'Name a pattern (text to find in files), a glob (file names), or both.',
      })
    const guest = await machines.guestOf(id)
    // $2 the pattern, $3 the glob: arguments, never part of the script
    const prune = all ? '' : '\\( -name .git -o -name node_modules \\) -prune -o'
    const name = glob ? (glob.includes('/') ? '-path "$3"' : '-name "$3"') : ''
    const find = `cd -- "$p" || exit 2; pwd >&2; find . ${prune} -type f ${name} -print`
    const script = pattern
      ? `${find} | sed 's|^\\./||' | tr '\\n' '\\0' | xargs -0 -r grep -nHE${ignoreCase ? 'i' : ''} -e "$2" -- 2>/dev/null | head -n ${limit + 1}`
      : `${find} | sed 's|^\\./||' | head -n ${limit + 1}`
    const r = await run(guest, script, path, { args: [pattern ?? '', glob ?? ''] })
    if (r.exitCode !== 0 && !r.stdout.length && /No such|can't cd/i.test(text(r.stderr)))
      fail(path, r.stderr, r.exitCode)
    const root = text(r.stderr).trim().split('\n')[0] || path
    const lines = text(r.stdout).split('\n').filter(Boolean)
    const truncated = lines.length > limit
    const kept = lines.slice(0, limit)
    const links = linksOf(originOf(c), {
      self: pathWith(`${base(id)}/search`, { path, pattern, glob }),
      machine: base(id),
    })
    if (!pattern) return c.json({ path: root, files: kept, truncated, _links: links }, 200)
    const matches = kept.flatMap((line) => {
      const found = /^(.*?):(\d+):(.*)$/.exec(line)
      return found ? [{ path: found[1]!, line: Number(found[2]), text: found[3]!.slice(0, MAX_LINE_CHARS) }] : []
    })
    return c.json({ path: root, matches, truncated, _links: links }, 200)
  }

  const batch: RouteHandler<Routes['batch']> = async (c) => {
    const { id } = c.req.valid('param')
    const { files } = c.req.valid('json')
    const guest = await machines.guestOf(id)
    const written: Array<{ path: string; bytes?: number; problem?: { code: string; detail?: string } }> = []
    for (let at = 0; at < files.length; at += BATCH_AT_ONCE)
      written.push(
        ...(await Promise.all(
          files.slice(at, at + BATCH_AT_ONCE).map(async ({ path, content, encoding = 'utf8' }) => {
            const bytes =
              encoding === 'base64' ? new Uint8Array(Buffer.from(content, 'base64')) : new TextEncoder().encode(content)
            try {
              return { path: await writeBytes(guest, path, bytes), bytes: bytes.length }
            } catch (error) {
              const problem =
                error instanceof ProblemError ? error : new ProblemError('internal', { detail: String(error) })
              return { path, problem: { code: problem.code, detail: problem.options.detail } }
            }
          }),
        )),
      )
    const failed = written.filter((file) => file.problem).length
    return c.json(
      { written, ok: written.length - failed, failed, _links: linksOf(originOf(c), { machine: base(id) }) },
      200,
    )
  }

  const putArchive: RouteHandler<Routes['putArchive']> = async (c) => {
    const { id } = c.req.valid('param')
    const { path } = c.req.valid('query')
    const bytes = new Uint8Array(await c.req.arrayBuffer())
    if (bytes.length > MAX_ARCHIVE_BYTES)
      throw new ProblemError('payload_too_large', {
        detail: `The archive is over ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB: split it.`,
      })
    if (!bytes.length)
      throw new ProblemError('bad_request', { detail: 'The body is empty: send the tar or tar.gz itself.' })
    const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b
    const guest = await machines.guestOf(id)
    // The list of what it held goes to stdout, so the answer can say how many entries landed
    const r = await run(guest, `mkdir -p -- "$p" && cd -- "$p" && pwd >&2 && tar -x${gzip ? 'z' : ''}vf - >&1`, path, {
      input: bytes,
    })
    if (r.exitCode !== 0)
      throw new ProblemError('bad_request', {
        detail: `It did not unpack into ${path}: ${text(r.stderr).trim().split('\n').at(-1) ?? `exit ${r.exitCode}`}. Send a tar or tar.gz.`,
      })
    const full = text(r.stderr).trim().split('\n')[0] ?? path
    return c.json(
      {
        path: full,
        bytes: bytes.length,
        entries: text(r.stdout).split('\n').filter(Boolean).length,
        _links: linksOf(originOf(c), { dir: pathWith(`${base(id)}/dir`, { path: full }), machine: base(id) }),
      },
      200,
    )
  }

  const copy: RouteHandler<Routes['copy']> = async (c) => {
    const { id } = c.req.valid('param')
    const { from: named, path, dest = path } = c.req.valid('json')
    const source = (await machines.row(named)) ?? (await machines.named(named))
    if (!source || !access.canSee(c, source.owner) || source.status !== 'running')
      throw new ProblemError('not_found', { detail: `No running machine ${named} of yours: list_machines shows them.` })
    const from = source.id
    // stderr's first line: the full path; stdout: the item packed with its own name at the top
    const packed = await run(
      await machines.guestOf(from),
      '[ -e "$p" ] || { echo "no such file" >&2; exit 2; }; cd -- "$(dirname -- "$p")" && d=$(pwd) && ' +
        'printf "%s/%s\\n" "${d%/}" "$(basename -- "$p")" >&2 && tar -czf - -- "$(basename -- "$p")"',
      path,
    )
    if (packed.exitCode !== 0) fail(`${path} on ${from}`, packed.stderr, packed.exitCode)
    if (packed.stdout.length > MAX_ARCHIVE_BYTES)
      throw new ProblemError('payload_too_large', {
        detail: `${path} is ${Math.round(packed.stdout.length / 1024 / 1024)} MB packed, over ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB: copy its parts one by one, or build it on this machine.`,
      })
    const fullPath = text(packed.stderr).trim().split('\n')[0] ?? path
    // Unpacked beside the destination, then a folder merges into it and a file replaces it
    const unpack =
      't=$(mktemp -d) || exit 1; tar -xzvf - -C "$t" && n=$(ls -A "$t") && mkdir -p -- "$(dirname -- "$p")" && ' +
      'if [ -d "$t/$n" ]; then mkdir -p -- "$p" && cp -a "$t/$n/." "$p/"; else cp -a "$t/$n" "$p"; fi; rc=$?; ' +
      'rm -rf "$t"; cd -- "$(dirname -- "$p")" && printf "%s/%s" "$(pwd)" "$(basename -- "$p")" >&2; exit $rc'
    const r = await run(await machines.guestOf(id), unpack, dest, { input: packed.stdout })
    if (r.exitCode !== 0) fail(dest, r.stderr, r.exitCode)
    const full = text(r.stderr).trim().split('\n').at(-1) ?? dest
    return c.json(
      {
        from,
        path: fullPath,
        dest: full,
        bytes: packed.stdout.length,
        entries: text(r.stdout).split('\n').filter(Boolean).length,
        _links: linksOf(originOf(c), { dir: pathWith(`${base(id)}/dir`, { path: full }), machine: base(id) }),
      },
      200,
    )
  }

  const getArchive: RouteHandler<Routes['getArchive']> = async (c) => {
    const { id } = c.req.valid('param')
    const { path } = c.req.valid('query')
    const guest = await machines.guestOf(id)
    const r = await run(
      guest,
      '[ -e "$p" ] || { echo "no such file" >&2; exit 2; }; cd -- "$(dirname -- "$p")" && tar -czf - -- "$(basename -- "$p")"',
      path,
    )
    if (r.exitCode !== 0) fail(path, r.stderr, r.exitCode)
    const name = path.replace(/\/+$/, '').split('/').at(-1) || 'archive'
    return c.body(r.stdout as never, 200, {
      'content-type': 'application/gzip',
      'content-disposition': `attachment; filename="${name.replace(/[^\w.-]/g, '_')}.tar.gz"`,
    }) as never
  }

  const dir: RouteHandler<Routes['dir']> = async (c) => {
    const { id } = c.req.valid('param')
    const { path } = c.req.valid('query')
    const guest = await machines.guestOf(id)
    const script = `cd -- "$p" || exit 2; pwd >&2; for f in * .[!.]* ..?*; do { [ -e "$f" ] || [ -L "$f" ]; } && stat -c '%F|%s|%Y|%n' -- "$f"; done | head -n ${MAX_ENTRIES + 1}`
    const r = await run(guest, script, path)
    if (r.exitCode !== 0) fail(path, r.stderr, r.exitCode)
    const full = text(r.stderr).trim().split('\n').at(-1) ?? path
    const lines = text(r.stdout).split('\n').filter(Boolean)
    const entries = lines.slice(0, MAX_ENTRIES).map((line) => {
      const [type = '', bytes = '0', modified = '0', ...name] = line.split('|')
      return {
        name: name.join('|'),
        type: TYPES[type] ?? ('other' as const),
        bytes: Number(bytes),
        modifiedAt: new Date(Number(modified) * 1000).toISOString(),
      }
    })
    entries.sort((a, b) => Number(b.type === 'dir') - Number(a.type === 'dir') || a.name.localeCompare(b.name))
    return c.json(
      {
        path: full,
        entries,
        truncated: lines.length > MAX_ENTRIES,
        _links: linksOf(originOf(c), { self: pathWith(`${base(id)}/dir`, { path: full }), machine: base(id) }),
      },
      200,
    )
  }

  return { read, write, edit, search, batch, putArchive, getArchive, copy, dir }
}
