/**
 * One container as a `Guest`: programs run through docker exec (stdin, stdout and stderr on one hijacked stream), and
 * a port inside is reached through an exec too (bash's /dev/tcp), so nothing needs a route to the container: it
 * works the same on a remote engine.
 */
import http from 'node:http'
import { Duplex, PassThrough, Readable } from 'node:stream'
import type Docker from 'dockerode'
import type { ExecResult, Guest, ProcessEnd, Subprocess } from '../index.js'

const DEFAULT_USER = 'user'
const PIDS = '/run/machine/pids'
/**
 * Starts a program in its own session (so a signal to its group reaches all it started), writes its pid, waits, and
 * writes how it ended ("exit 3", "signal 15"): an exec's own exit code can't tell a signal from exit 143.
 */
const SUPERVISE = [
  'use POSIX ();',
  'my ($pidfile, $statusfile) = splice(@ARGV, 0, 2);',
  'my $pid = fork() // die "fork: $!";',
  'if (!$pid) { POSIX::setsid(); open(my $f, ">", $pidfile); print $f $$; close $f; exec { $ARGV[0] } @ARGV; print STDERR "$ARGV[0]: $!\\n"; POSIX::_exit(127) }',
  '$SIG{$_} = "IGNORE" for qw(INT TERM HUP QUIT PIPE);',
  'waitpid($pid, 0); my $status = $?;',
  'open(my $s, ">", $statusfile); print $s ($status & 127 ? "signal " . ($status & 127) : "exit " . ($status >> 8)); close $s;',
  'exit($status & 127 ? 128 + ($status & 127) : $status >> 8);',
].join(' ')
/**
 * Opens 127.0.0.1:<port>, says R once it is open, then relays both ways in one process; when either side ends it
 * exits, so both end (no half-close) and the server inside sees the connection close.
 */
const TUNNEL = [
  'use IO::Socket::INET; use IO::Select;',
  'my $s = IO::Socket::INET->new(PeerAddr => "127.0.0.1", PeerPort => $ARGV[0], Proto => "tcp") or exit 7;',
  'sub put { my ($to, $bytes) = @_; while (length $bytes) { my $n = syswrite($to, $bytes) // exit 0; substr($bytes, 0, $n) = "" } }',
  'put(\\*STDOUT, "R");',
  'my $select = IO::Select->new(\\*STDIN, $s);',
  'while (my @ready = $select->can_read) { for my $from (@ready) {',
  '  my $n = sysread($from, my $bytes, 65536); exit 0 unless $n;',
  '  if (fileno($from) == fileno($s)) { put(\\*STDOUT, $bytes) } else { put($s, $bytes) }',
  '} }',
].join(' ')

interface Started {
  stream: Duplex
  stdout: PassThrough
  stderr: PassThrough
  /** How it ended: an exit code, or a signal (an exec killed by a signal reports 128 + its number). */
  ended: Promise<ProcessEnd>
}

const random = () => Math.random().toString(36).slice(2, 12)

const endOf = (code: number | null | undefined): ProcessEnd =>
  code === null || code === undefined
    ? { type: 'lost' }
    : code > 128 && code <= 128 + 64
      ? { type: 'signal', signal: code - 128 }
      : { type: 'exit', code }

export const dockerGuest = (docker: Docker, container: Docker.Container, onStop: () => Promise<void>) => {
  const start = async (
    cmd: string[],
    opts: { user?: string; stdin?: boolean; cwd?: string; env?: Record<string, string> } = {},
  ): Promise<Started> => {
    const exec = await container.exec({
      Cmd: cmd,
      User: opts.user ?? DEFAULT_USER,
      AttachStdin: Boolean(opts.stdin),
      AttachStdout: true,
      AttachStderr: true,
      Tty: false,
      ...(opts.cwd ? { WorkingDir: opts.cwd } : {}),
      ...(opts.env ? { Env: Object.entries(opts.env).map(([key, value]) => `${key}=${value}`) } : {}),
    })
    const stream = (await exec.start({ hijack: true, stdin: Boolean(opts.stdin) })) as unknown as Duplex
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    docker.modem.demuxStream(stream, stdout, stderr)
    const closed = new Promise<void>((resolve) => {
      stream.once('end', resolve)
      stream.once('close', resolve)
      stream.once('error', () => resolve())
    })
    const ended = closed.then(async (): Promise<ProcessEnd> => {
      stdout.end()
      stderr.end()
      for (let attempt = 0; attempt < 100; attempt++) {
        const state = await exec.inspect().catch(() => undefined)
        if (!state) return { type: 'lost' }
        if (!state.Running) return endOf(state.ExitCode)
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      return { type: 'lost' }
    })
    return { stream, stdout, stderr, ended }
  }

  const collect = (stream: PassThrough) => {
    const chunks: Buffer[] = []
    stream.on('data', (chunk: Buffer) => chunks.push(chunk))
    return () => Buffer.concat(chunks)
  }

  const exec = (async (
    file: string,
    args: string[] = [],
    opts: { input?: string | Uint8Array; user?: string; encoding?: 'buffer' } = {},
  ) => {
    const run = await start([file, ...args], { user: opts.user, stdin: opts.input !== undefined })
    const stdout = collect(run.stdout)
    const stderr = collect(run.stderr)
    if (opts.input !== undefined) run.stream.end(typeof opts.input === 'string' ? Buffer.from(opts.input) : opts.input)
    const end = await run.ended
    const exitCode = end.type === 'exit' ? end.code : end.type === 'signal' ? 128 + end.signal : null
    return opts.encoding === 'buffer'
      ? { stdout: new Uint8Array(stdout()), stderr: new Uint8Array(stderr()), exitCode }
      : { stdout: stdout().toString('utf8'), stderr: stderr().toString('utf8'), exitCode }
  }) as Guest['exec']

  const spawn: Guest['spawn'] = async (file, args, opts) => {
    const name = random()
    const pidFile = `${PIDS}/${name}.pid`
    const statusFile = `${PIDS}/${name}.status`
    const run = await start(['perl', '-e', SUPERVISE, pidFile, statusFile, file, ...args], {
      user: opts.user,
      stdin: true,
      cwd: opts.cwd,
      env: opts.env,
    })
    let pid = 0
    for (let attempt = 0; attempt < 200 && !pid; attempt++) {
      const read = (await exec('cat', [pidFile], { user: 'root' })) as ExecResult<string>
      pid = Number(read.stdout.trim())
      if (!pid) await new Promise((resolve) => setTimeout(resolve, 10))
    }
    if (!pid) {
      run.stream.destroy()
      throw new Error(`${file} did not start`)
    }
    const subprocess: Subprocess = {
      pid,
      // Closing it half-closes the exec's stream (the program sees end of input) without waiting for the program
      stdin: new WritableStream<Uint8Array>({
        write: (chunk) =>
          new Promise<void>((resolve, reject) =>
            run.stream.write(chunk, (error) => (error ? reject(error) : resolve())),
          ),
        close: () => void run.stream.end(),
        abort: () => void run.stream.end(),
      }),
      stdout: Readable.toWeb(run.stdout) as ReadableStream<Uint8Array>,
      stderr: Readable.toWeb(run.stderr) as ReadableStream<Uint8Array>,
      ended: run.ended.then(async (end): Promise<ProcessEnd> => {
        const read = (await exec('sh', ['-c', 'cat "$0"; rm -f "$0" "$1"', statusFile, pidFile], {
          user: 'root',
        }).catch(() => undefined)) as ExecResult<string> | undefined
        const [kind, number] = (read?.stdout ?? '').trim().split(' ')
        if (kind === 'signal') return { type: 'signal', signal: Number(number) }
        if (kind === 'exit') return { type: 'exit', code: Number(number) }
        // No status: the machine went away under it
        return end.type === 'exit' ? { type: 'lost' } : end
      }),
    }
    return subprocess
  }

  /** A stream to 127.0.0.1:<port> inside, or a rejection (ECONNREFUSED) when nothing listens there. */
  const tunnel = async (port: number) => {
    const run = await start(['perl', '-e', TUNNEL, String(port)], { stdin: true })
    run.stderr.resume()
    const opened = await new Promise<boolean>((resolve) => {
      run.stdout.once('readable', () => {
        const first = run.stdout.read(1) as Buffer | null
        resolve(first?.toString() === 'R')
      })
      void run.ended.then(() => resolve(false))
    })
    if (!opened) {
      run.stream.destroy()
      throw Object.assign(new Error(`ECONNREFUSED: connect to 127.0.0.1:${port}: nothing listens there`), {
        code: 'ECONNREFUSED',
      })
    }
    const duplex = new Duplex({
      read: () => run.stdout.resume(),
      write: (chunk, _encoding, done) => run.stream.write(chunk, done),
      final: (done) => {
        run.stream.end()
        done()
      },
      destroy: (error, done) => {
        run.stream.destroy()
        done(error)
      },
    })
    run.stdout.on('data', (chunk: Buffer) => {
      if (!duplex.push(chunk)) run.stdout.pause()
    })
    run.stdout.on('end', () => duplex.push(null))
    return duplex
  }

  const fetch: Guest['fetch'] = async (url, init = {}) => {
    const target = new URL(url)
    const socket = await tunnel(Number(target.port || 80))
    const headers: Record<string, string> = { connection: 'close', host: target.host }
    new Headers(init.headers).forEach((value, key) => (headers[key] = value))
    const body =
      init.body === undefined || init.body === null
        ? undefined
        : typeof init.body === 'string'
          ? init.body
          : init.body instanceof Uint8Array || init.body instanceof ArrayBuffer
            ? Buffer.from(init.body as ArrayBuffer)
            : Buffer.from(await new Response(init.body).arrayBuffer())
    return new Promise<Response>((resolve, reject) => {
      const request = http.request(
        {
          createConnection: () => socket as never,
          method: init.method ?? 'GET',
          path: `${target.pathname}${target.search}`,
          headers,
          setHost: false,
        },
        (answer) => {
          const status = answer.statusCode ?? 502
          const responseHeaders = new Headers()
          for (const [key, value] of Object.entries(answer.headers))
            for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value])
              responseHeaders.append(key, one)
          const empty = status === 204 || status === 304 || init.method === 'HEAD'
          if (empty) answer.resume()
          resolve(
            new Response(empty ? null : (Readable.toWeb(answer) as ReadableStream<Uint8Array>), {
              status,
              statusText: answer.statusMessage,
              headers: responseHeaders,
            }),
          )
        },
      )
      request.on('error', reject)
      init.signal?.addEventListener('abort', () => request.destroy(new Error('aborted')))
      request.end(body)
    })
  }

  const guest: Guest = {
    exec,
    spawn,
    fetch,
    connect: async (port) => {
      const socket = await tunnel(port)
      // An end first, which the program inside reads as the connection closing; then the stream itself goes
      return {
        close: async () => {
          socket.end()
          setTimeout(() => socket.destroy(), 1_000).unref()
        },
      }
    },
    exited: container.wait().then(
      (result: { StatusCode?: number }) => ({
        kind: 'exited',
        reason: `the container ended (${result.StatusCode ?? '?'})`,
      }),
      (error: Error) => ({ kind: 'lost', reason: error.message }),
    ),
    // A container has no console of its own (capabilities.console is false)
    onOutput: () => undefined,
    stop: () => void onStop(),
  }
  return guest
}
