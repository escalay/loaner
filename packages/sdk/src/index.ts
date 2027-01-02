/**
 * A client for the Loaner: disposable Linux machines, from code.
 *
 * @example
 * const machines = loanerClient({ url: 'https://machines.example.com', key: process.env.MACHINES_KEY })
 * const machine = await machines.create({ template: 'py' })
 * const { exitCode, output } = await machine.run('python3 -c "print(6 * 7)"')
 * await machine.files.write('~/app/main.py', 'print("hi")')
 * const url = await machine.ports.share(8000)
 * await machine.delete()
 */
import { httpOf, type ClientOptions, type Http } from './http.js'

export { LoanerError, type ClientOptions } from './http.js'

export interface NetworkPolicy {
  mode: 'open' | 'allowlist' | 'off'
  allow?: string[]
  deny?: string[]
}

export interface MachineOptions {
  name?: string
  labels?: Record<string, string>
  /** A template (`machines.templates.create`) to start from: its tools installed already. */
  template?: string
  runtime?: 'container' | 'wasm'
  distro?: 'debian' | 'alpine'
  memoryMiB?: number
  cpus?: number
  diskMiB?: number
  /** Minutes it may sit unused before it stops (default 120). */
  ttlMinutes?: number
  network?: NetworkPolicy
  /** A snapshot's id to start a copy of. */
  fromSnapshot?: string
}

/** A machine's card, as the API answers it. */
export interface MachineCard {
  id: string
  name: string | null
  status: 'booting' | 'running' | 'stopped' | 'lost'
  runtime: string
  distro: string
  template: string | null
  labels: Record<string, string>
  stopReason: string | null
  endReason: string | null
  [field: string]: unknown
}

export interface RunOptions {
  cwd?: string
  env?: Record<string, string>
  /** Text for its stdin, which then closes. */
  stdin?: string
  /** Stop it after this long (default 600; 0 never, for a server). */
  timeoutSeconds?: number
  /** Hears its output as it comes (stdout and stderr together, in order). */
  onOutput?: (text: string) => void
}

/** How a command ended, and everything it printed. */
export interface CommandResult {
  id: string
  /** `exited` (see `exitCode`), `timed_out`, `killed`, `lost` or `not_started`. */
  state: string
  exitCode: number | null
  output: string
  /** `exitCode` 0. */
  ok: boolean
}

interface CommandCard {
  id: string
  status: string
  state: string
  exitCode: number | null
}

const MACHINES = '/api/v1/machines'
const COMMANDS = '/api/v1/commands'
const quote = (value: string) => encodeURIComponent(value)

/** A running command: its id, and ways to follow, answer and stop it. */
const commandOf = (http: Http, id: string) => {
  /** Reads its output from `offset` until it ends, telling `onOutput` each piece; then how it ended. */
  const wait = async (onOutput?: (text: string) => void): Promise<CommandResult> => {
    let offset = 0
    let output = ''
    for (;;) {
      const slice = await http<{ text: string; nextOffset: number; eof: boolean }>('GET', `${COMMANDS}/${id}/output`, {
        query: { offset, wait: 25 },
      })
      if (slice.text) {
        output += slice.text
        onOutput?.(slice.text)
      }
      offset = slice.nextOffset
      if (slice.eof) break
    }
    let card = await http<CommandCard>('GET', `${COMMANDS}/${id}`)
    while (card.status === 'running')
      card = await http<CommandCard>('GET', `${COMMANDS}/${id}`, { query: { wait: 25 } })
    return { id, state: card.state, exitCode: card.exitCode, output, ok: card.exitCode === 0 }
  }
  return {
    id,
    wait,
    /** Types into its stdin (a command started with `interactive`). */
    send: (data: string, { eof = false } = {}) => http('POST', `${COMMANDS}/${id}/input`, { body: { data, eof } }),
    /** Stops it and everything it started (TERM, then KILL if it hangs on). */
    kill: (signal: 'TERM' | 'KILL' | 'INT' | 'HUP' = 'TERM') =>
      http('POST', `${COMMANDS}/${id}/signal`, { body: { signal } }),
  }
}

export type Command = ReturnType<typeof commandOf>

/** A machine: its card, and everything to do with it. */
export interface Machine {
  id: string
  card: MachineCard
  run(cmd: string, options?: RunOptions): Promise<CommandResult>
  start(cmd: string, options?: Omit<RunOptions, 'onOutput'> & { interactive?: boolean }): Promise<Command>
  script(
    script: string,
    options?: RunOptions & {
      language?: 'bash' | 'sh' | 'python3' | 'node'
      args?: string[]
      failFast?: boolean
    },
  ): Promise<CommandResult>
  files: {
    read(path: string): Promise<string>
    write(path: string, content: string): Promise<unknown>
    writeMany(files: Record<string, string>): Promise<unknown>
    edit(path: string, edits: { oldText: string; newText: string; replaceAll?: boolean }[]): Promise<unknown>
    list(path?: string): Promise<{ name: string; type: string; bytes: number }[]>
    search(
      pattern: string,
      options?: { path?: string; glob?: string },
    ): Promise<{ path: string; line: number; text: string }[]>
    /** Copies a file or folder from another of your machines into this one, server to server. */
    copyFrom(
      from: string | { id: string },
      path: string,
      options?: { dest?: string },
    ): Promise<{ from: string; path: string; dest: string; bytes: number; entries: number }>
  }
  ports: {
    wait(port: number, options?: { seconds?: number }): Promise<boolean>
    share(port: number, options?: { password?: string }): Promise<string>
    unshare(port: number): Promise<unknown>
    fetch(
      port: number,
      path?: string,
      init?: { method?: string; headers?: Record<string, string>; body?: string },
    ): Promise<{ status: number; headers: Record<string, string>; body: string }>
  }
  fork(options: {
    count?: number
    commands?: string[]
    name?: string
    cwd?: string
  }): Promise<{ machine: Machine; result: CommandResult | undefined }[]>
  snapshot(name: string): Promise<string>
  setNetwork(network: NetworkPolicy): Promise<unknown>
  keepAlive(ttlMinutes: number): Promise<unknown>
  refresh(): Promise<MachineCard>
  delete(): Promise<unknown>
}

const machineOf = (http: Http, card: MachineCard): Machine => {
  const at = `${MACHINES}/${quote(card.id)}`
  const start = async (cmd: string, options: Omit<RunOptions, 'onOutput'> & { interactive?: boolean } = {}) => {
    const { id } = await http<CommandCard>('POST', `${at}/commands`, {
      body: { cmd, wait: 0, ...options },
    })
    return commandOf(http, id)
  }
  return {
    id: card.id,
    card,
    /** Runs a shell command (sh -c, as "user" in the home folder) and waits for it however long it takes. */
    run: async (cmd: string, { onOutput, ...options }: RunOptions = {}) => (await start(cmd, options)).wait(onOutput),
    /** Starts a command and answers at once: a server, a watcher, anything you follow or stop later. */
    start,
    /** Runs a whole script as one command, stopping at its first failing line unless `failFast` is false. */
    script: async (
      script: string,
      {
        language,
        args,
        failFast,
        onOutput,
        ...options
      }: RunOptions & {
        language?: 'bash' | 'sh' | 'python3' | 'node'
        args?: string[]
        failFast?: boolean
      } = {},
    ) => {
      const { id } = await http<CommandCard>('POST', `${at}/scripts`, {
        body: {
          script,
          wait: 0,
          ...(language ? { language } : {}),
          ...(args ? { args } : {}),
          ...(failFast === undefined ? {} : { failFast }),
          ...options,
        },
      })
      return commandOf(http, id).wait(onOutput)
    },
    files: {
      read: async (path: string) =>
        (await http<{ content: string }>('GET', `${at}/files`, { query: { path } })).content,
      write: (path: string, content: string) => http('PUT', `${at}/files`, { query: { path }, body: { content } }),
      /** Writes many files in one call: `{ '~/app/a.py': '…' }`. */
      writeMany: (files: Record<string, string>) =>
        http('POST', `${at}/files/batch`, {
          body: { files: Object.entries(files).map(([path, content]) => ({ path, content })) },
        }),
      /** Replaces exact text, all edits or none (each `oldText` must appear exactly once). */
      edit: (path: string, edits: { oldText: string; newText: string; replaceAll?: boolean }[]) =>
        http('PATCH', `${at}/files`, { query: { path }, body: { edits } }),
      list: async (path = '~') =>
        (
          await http<{ entries: { name: string; type: string; bytes: number }[] }>('GET', `${at}/dir`, {
            query: { path },
          })
        ).entries,
      search: async (pattern: string, { path = '~', glob }: { path?: string; glob?: string } = {}) =>
        (
          await http<{ matches: { path: string; line: number; text: string }[] }>('GET', `${at}/search`, {
            query: { path, pattern, glob },
          })
        ).matches,
      copyFrom: (from: string | { id: string }, path: string, { dest }: { dest?: string } = {}) =>
        http<{ from: string; path: string; dest: string; bytes: number; entries: number }>('POST', `${at}/copy`, {
          body: { from: typeof from === 'string' ? from : from.id, path, ...(dest ? { dest } : {}) },
        }),
    },
    ports: {
      /** Waits (up to `seconds`, at most 25 per try) until something listens on `port`. */
      wait: async (port: number, { seconds = 60 } = {}) => {
        for (const until = Date.now() + seconds * 1000; ;) {
          const answer = await http<{ listening: boolean }>('GET', `${at}/ports/${port}`, {
            query: { wait: Math.min(25, Math.max(1, Math.ceil((until - Date.now()) / 1000))) },
          })
          if (answer.listening) return true
          if (Date.now() >= until) return false
        }
      },
      /** A public URL anyone can open for `port` (treat it like a password). */
      share: async (port: number, options: { password?: string } = {}) =>
        (await http<{ url: string }>('POST', `${at}/ports/${port}/share`, { body: options })).url,
      unshare: (port: number) => http('DELETE', `${at}/ports/${port}/share`),
      /** An HTTP request to a server inside: its status, headers and body. */
      fetch: (
        port: number,
        path = '/',
        init: { method?: string; headers?: Record<string, string>; body?: string } = {},
      ) =>
        http<{ status: number; headers: Record<string, string>; body: string }>('POST', `${at}/ports/${port}/fetch`, {
          body: { path, ...init },
        }),
    },
    /**
     * Copies it, as it is now: `count` copies, or one per command in `commands`, each run on its copy right away.
     * Answers the copies (with their command's result when there was one).
     */
    fork: async (options: { count?: number; commands?: string[]; name?: string; cwd?: string }) => {
      const answer = await http<{
        forks: {
          id?: string
          machine?: MachineCard
          command?: CommandCard & { output?: { tail: string } }
          problem?: { detail?: string }
        }[]
      }>('POST', `${at}/fork`, { body: { ...options, ...(options.commands ? { wait: 25 } : {}) } })
      return Promise.all(
        answer.forks.map(async (slot) => {
          if (!slot.machine) throw new Error(`a copy did not start: ${slot.problem?.detail ?? 'unknown'}`)
          const machine = machineOf(http, slot.machine)
          // Finished or not, its result is the whole story: every byte it printed and how it ended
          const result = slot.command ? await commandOf(http, slot.command.id).wait() : undefined
          return { machine, result }
        }),
      )
    },
    /** Saves it as a snapshot that `create({ fromSnapshot })` starts copies of. */
    snapshot: async (name: string) => (await http<{ id: string }>('POST', `${at}/snapshots`, { body: { name } })).id,
    /** Changes what it may reach, from its next connection. */
    setNetwork: (network: NetworkPolicy) => http('PATCH', at, { body: { network } }),
    /** Keeps it from stopping idle for `ttlMinutes` from now. */
    keepAlive: (ttlMinutes: number) => http('PATCH', at, { body: { ttlMinutes } }),
    refresh: () => http<MachineCard>('GET', at),
    /** Powers it off for good, with its files. */
    delete: () => http('DELETE', at),
  }
}

export interface TemplateCard {
  name: string
  status: 'building' | 'ready' | 'failed'
  image: string | null
  dockerfile: string | null
  distro: string | null
  /** The machines it starts: a template is built for one runtime. */
  runtime: 'container' | 'wasm'
  memoryMiB: number | null
  error: string | null
  /** One of Loaner's own (TEMPLATES_BUILTIN), such as `node`: every key can use it. */
  builtin: boolean
}

/** A deployment's card: where it is, and where it is up to. */
export interface DeploymentCard {
  name: string
  kind: 'preview' | 'app'
  /** `waiting` for its upload, `building`, `ready` (served at `url`), or `failed` (`step` and `error` say why). */
  status: 'waiting' | 'building' | 'ready' | 'failed'
  step: string | null
  error: string | null
  framework: string | null
  url: string | null
  machine: string | null
  port: number | null
  /** Its environment's names: the values are never shown. */
  env: string[]
  ttlMinutes: number | null
  /** The memory its machine has, for its build and its app. */
  memoryMiB: number
  [field: string]: unknown
}

export interface DeploymentOptions {
  name: string
  /** `preview` (the default) stops after `ttlMinutes` idle; `app` keeps running until deleted. */
  kind?: 'preview' | 'app'
  /** Environment for its build and start; PORT and HOST are set for it. */
  env?: Record<string, string>
  ttlMinutes?: number
  /** A database for its server that outlives every deploy: `dataClient()` from `loaner-sdk/data`. */
  data?: boolean
  /** Asks whoever opens its URL for this first. */
  password?: string
  /** Its machine's memory, for a build that needs more than the server's default (2048). */
  memoryMiB?: number
}

/** A part of a deployment's log: the command that wrote it, how it is going, and its last lines. */
export interface LogPart {
  command: string
  state: string
  exitCode: number | null
  endReason: string | null
  lines: string
  nextOffset: number
  [field: string]: unknown
}

/** A deployment that ended `failed`: its card says at which step, and `error` why. */
export class DeploymentFailed extends Error {
  constructor(readonly card: DeploymentCard) {
    super(`${card.name} failed at ${card.step ?? 'an unknown step'}: ${card.error ?? ''}`)
    this.name = 'DeploymentFailed'
  }
}

/** A page online at a URL of its own. */
export interface ArtifactCard {
  name: string
  title: string
  url: string
  /** The live version: pass it as `baseVersion` to change the artifact. */
  version: number
  /** Whether it asks for a password (`urls.lock`). */
  locked: boolean
  createdAt: string
  updatedAt: string
  [field: string]: unknown
}
export interface PublishedArtifact extends ArtifactCard {
  files: { path: string; bytes: number; type: string }[]
  /** What would quietly fail once it is open. */
  warnings: string[]
}
/** A file's path, and its text or bytes. */
export type ArtifactFiles = Record<string, string | Uint8Array>
export interface ArtifactVersion {
  version: number
  live: boolean
  label: string | null
  publishedBy: string | null
  files: number
  bytes: number
  createdAt: string
}
/** What a real browser met when it opened an artifact. */
export interface ArtifactLook {
  title: string
  /** Script errors, blocked or missing files, a page wider than a phone; none is a good sign. */
  problems: { kind: string; text: string }[]
  /** PNG addresses, open for an hour: a desktop in light, a phone in dark. */
  pictures: { desktop: string; phone: string }
  /** A picture shows 2,000 px of it: look again with `from` for the rest. */
  pageHeights: { desktop: number; phone: number }
}
export interface ArtifactPerson {
  id: string
  name: string
  level: 'write' | 'admin'
  owner: boolean
  seenAt: string | null
  /** Opens the artifact as them; only in the answer that made it. */
  link?: string
}
export interface StoredDocument<Data = Record<string, unknown>> {
  id: string
  path: string
  data: Data
  /** Pass it as `ifVersion` to change this document. */
    version: number
  updatedAt: string
  /** The id of whoever made it. */
  by: string | null
}

/** Who may read and write at a path and under it, at the least. */
export interface DataRule {
  path: string
  read?: 'view' | 'write' | 'admin' | 'creator' | 'self'
  write?: 'view' | 'write' | 'admin' | 'creator' | 'self'
}
export interface DataInfo {
  documents: number
  maxDocuments: number
  bytes: number
  maxBytes: number
  collections: { name: string; documents: number }[]
  rules: DataRule[]
  /** The days `restore` can go back to. */
  copies: string[]
}
/** Something of yours at a public address. */
export interface PublicUrl {
  name: string
  url: string
  kind: 'artifact' | 'deployment' | 'port'
  title: string
  locked: boolean
}

const ARTIFACTS = '/api/v1/artifacts'
const ARTIFACT_UPLOADS = '/api/v1/artifact-uploads'
const URLS = '/api/v1/urls'

const filesFor = (files: ArtifactFiles) =>
  Object.entries(files).map(([path, content]) =>
    typeof content === 'string'
      ? { path, content }
      : { path, content: Buffer.from(content).toString('base64'), encoding: 'base64' },
  )

const urlsOf = (http: Http) => ({
  /** Every artifact, deployment and shared port you have online. */
  list: async () => (await http<{ urls: PublicUrl[] }>('GET', URLS)).urls,
  /** Asks whoever opens it for a password first. Leave it out to have one made up: it is in this answer only. */
  lock: (name: string, password?: string) =>
    http<PublicUrl & { password?: string }>('PUT', `${URLS}/${quote(name)}/password`, {
      body: password === undefined ? {} : { password },
    }),
  /** Opens it to anyone with the URL again. */
  unlock: (name: string) => http('DELETE', `${URLS}/${quote(name)}/password`),
})

/** The database of an artifact or a deployment, for its owner. `as` reads or writes as someone with less would. */
const dataOf = (http: Http, name: string) => {
  const at = (rest = '') => `/api/v1/data/${quote(name)}${rest}`
  return {
    /** Its collections, its rules, how full it is, and the days it can go back to. */
    info: () => http<DataInfo>('GET', at()),
    get: async <Data = Record<string, unknown>>(path: string, { as }: { as?: string } = {}) =>
      (await http<{ document: StoredDocument<Data> }>('GET', at('/document'), { query: { path, as } })).document,
    query: <Data = Record<string, unknown>>(query: {
      collection: string
      where?: { field: string; op: string; value: unknown }[]
      orderBy?: { field: string; direction?: 'asc' | 'desc' }
      limit?: number
      after?: string
      as?: string
    }) => http<{ documents: StoredDocument<Data>[]; next: string | null }>('POST', at('/query'), { body: query }),
    /** All or none; a document that exists needs `ifVersion`. */
    write: async (
      ops: {
        op: 'set' | 'create' | 'merge' | 'update' | 'delete'
        path: string
        data?: Record<string, unknown>
        ifVersion?: number
      }[],
      { as }: { as?: string } = {},
    ) =>
      (
        await http<{ written: { path: string; version: number | null }[] }>('POST', at('/write'), {
          body: { ops, ...(as ? { as } : {}) },
        })
      ).written,
    /** Replaces every rule. */
    setRules: (rules: DataRule[]) => http<DataInfo>('PUT', at('/rules'), { body: { rules } }),
    /** Takes it back to the start of a day in `info().copies`; what came after is lost. */
    restore: (day: string) => http<DataInfo>('POST', at('/restore'), { body: { day } }),
  }
}

const artifactsOf = (http: Http) => {
  const at = (name: string, rest = '') => `${ARTIFACTS}/${quote(name)}${rest}`
  const uploadLink = (options: { name?: string; title?: string } = {}) =>
    http<{ url: string; expiresAt: string; send: string }>('POST', ARTIFACT_UPLOADS, { body: options })
  return {
    /** Puts a page online: `files` holds an index.html. With no name its URL is random. */
    publish: (
      files: ArtifactFiles,
      options: { name?: string; title?: string; label?: string; password?: string } = {},
    ) => http<PublishedArtifact>('POST', ARTIFACTS, { body: { ...options, files: filesFor(files) } }),
    /** Publishes changed files as the next version; the others stay unless `replace`. */
    update: (
      name: string,
      files: ArtifactFiles,
      options: { baseVersion: number; remove?: string[]; replace?: boolean; title?: string; label?: string },
    ) => http<PublishedArtifact>('POST', at(name, '/versions'), { body: { ...options, files: filesFor(files) } }),
    /** Replaces exact text in a file (index.html unless `path`) as the next version: all edits or none. */
    edit: (
      name: string,
      edits: { oldText: string; newText: string; replaceAll?: boolean }[],
      options: { baseVersion: number; path?: string; label?: string },
    ) => http<PublishedArtifact>('POST', at(name, '/edits'), { body: { ...options, edits } }),
    /** Publishes a folder on this computer (Node only), whole, as a new artifact or as `name`'s next version. */
    publishFolder: async (
      folder: string,
      { password, ...options }: { name?: string; title?: string; password?: string } = {},
    ) => {
      const { packFolder } = await import('./pack.js')
      const data = await packFolder(folder)
      const { url } = await uploadLink(options)
      const made = await http<PublishedArtifact>('PUT', new URL(url).pathname, {
        bytes: { data, type: 'application/gzip' },
      })
      if (password === undefined) return made
      await urlsOf(http).lock(made.name, password)
      return { ...made, locked: true }
    },
    /** A link that takes a folder with no key, for an hour; `send` is the command that sends one. */
    uploadLink,
    get: (name: string) => http<PublishedArtifact>('GET', at(name)),
    list: async () =>
      (await http<{ _embedded: { artifacts: ArtifactCard[] } }>('GET', ARTIFACTS, { query: { limit: 100 } }))._embedded
        .artifacts,
    /** A file's source, live or from an earlier `version`; `encoding` is base64 for a binary one. */
    read: (name: string, path = 'index.html', options: { version?: number; offset?: number; limit?: number } = {}) =>
      http<{ version: number; content: string; encoding: 'utf8' | 'base64'; nextOffset: number | null }>(
        'GET',
        at(name, '/file'),
        { query: { path, ...options } },
      ),
    versions: async (name: string) =>
      (await http<{ versions: ArtifactVersion[] }>('GET', at(name, '/versions'))).versions,
    /** Opens it in a real browser, on a desktop and a phone, and says what went wrong; `as` `me` or someone invited. */
    look: (name: string, options: { path?: string; as?: string; from?: number } = {}) =>
      http<ArtifactLook>('POST', at(name, '/look'), { query: options }),
    /** Publishes an earlier version's files again, as a new version. */
    restore: (name: string, versions: { baseVersion: number; version: number }) =>
      http<PublishedArtifact>('POST', at(name, '/restore'), { body: versions }),
    /** Deletes it with every version, its database and its people. */
    delete: (name: string) => http('DELETE', at(name)),
    /** Lets someone write, and answers their personal `link`, once. */
    invite: (name: string, person: string, level: 'write' | 'admin' = 'write') =>
      http<ArtifactPerson & { link: string }>('POST', at(name, '/people'), { body: { name: person, level } }),
    /** Another personal link: your own, or someone's by their id. `endOthers` stops the ones they had. */
    link: (name: string, person = 'me', options: { endOthers?: boolean } = {}) =>
      http<ArtifactPerson & { link: string }>('POST', at(name, `/people/${quote(person)}/links`), { body: options }),
    people: async (name: string) => (await http<{ people: ArtifactPerson[] }>('GET', at(name, '/people'))).people,
    changePerson: (name: string, person: string, change: { name?: string; level?: 'write' | 'admin' }) =>
      http<ArtifactPerson>('PATCH', at(name, `/people/${quote(person)}`), { body: change }),
    uninvite: (name: string, person: string) => http('DELETE', at(name, `/people/${quote(person)}`)),
    /** What people saved on it, for its owner. */
    data: (name: string) => dataOf(http, name),
    /** How to make a good page, by topic, and whole pages to start from. */
    guide: (topic?: string) =>
      http<{ text: string; topics: { topic: string; about: string }[] }>('GET', '/api/v1/artifact-guide', {
        query: { topic },
      }),
  }
}

const DEPLOYMENTS = '/api/v1/deployments'

const deploymentsOf = (http: Http) => {
  /** Waits until it is ready (its card) or failed (throws `DeploymentFailed`). */
  const wait = async (name: string) => {
    for (;;) {
      const card = await http<DeploymentCard>('GET', `${DEPLOYMENTS}/${quote(name)}`, {
        query: { wait: 25 },
      })
      if (card.status === 'ready') return card
      if (card.status === 'failed') throw new DeploymentFailed(card)
    }
  }
  const upload = (name: string, archive: Uint8Array<ArrayBuffer>) =>
    http<DeploymentCard>('PUT', `${DEPLOYMENTS}/${quote(name)}/archive`, {
      bytes: { data: archive, type: 'application/gzip' },
    })
  return {
    /** Deploys from git or a machine's folder, or (`upload: true`) waits for `upload`; answers at once. */
    create: (
      deployment: DeploymentOptions & {
        git?: { url: string; ref?: string; path?: string; token?: string }
        machine?: { id: string; path?: string }
        upload?: boolean
      },
    ) => http<DeploymentCard>('POST', DEPLOYMENTS, { body: deployment }),
    /** Sends a tar.gz of the app's folder (its files at the top) to a deployment made with `upload: true`. */
    upload,
    get: (name: string) => http<DeploymentCard>('GET', `${DEPLOYMENTS}/${quote(name)}`),
    wait,
    list: async () =>
      (await http<{ _embedded: { deployments: DeploymentCard[] } }>('GET', DEPLOYMENTS))._embedded.deployments,
    /** Its build log and its running app's log, apart (`of`), with the last `lines` of each. */
    logs: (name: string, { of, lines }: { of?: 'all' | 'build' | 'app'; lines?: number } = {}) =>
      http<{ build: (LogPart & { step: string })[]; app: LogPart | null }>(
        'GET',
        `${DEPLOYMENTS}/${quote(name)}/logs`,
        {
          query: { of, lines },
        },
      ),
    /** Takes it down: its URL stops answering and its machine stops. */
    delete: (name: string) => http('DELETE', `${DEPLOYMENTS}/${quote(name)}`),
    /** What its server saved, when it was deployed with `data: true`. */
    data: (name: string) => dataOf(http, name),
    /**
     * Deploys a folder on this computer (Node only): packs it (what git keeps, never `.env` files), uploads it, and
     * waits until it is ready (its card, with `url`) or failed (throws `DeploymentFailed`).
     */
    deploy: async (folder: string, deployment: DeploymentOptions) => {
      const { packFolder } = await import('./pack.js')
      const archive = await packFolder(folder)
      await http<DeploymentCard>('POST', DEPLOYMENTS, { body: { ...deployment, upload: true } })
      await upload(deployment.name, archive)
      return wait(deployment.name)
    },
  }
}

export const loanerClient = (options: ClientOptions) => {
  const http = httpOf(options)
  return {
    /** A new machine, running and ready for commands. */
    create: async (machine: MachineOptions = {}) =>
      machineOf(http, await http<MachineCard>('POST', MACHINES, { body: machine })),
    /** A machine you made earlier. */
    get: async (id: string) => machineOf(http, await http<MachineCard>('GET', `${MACHINES}/${quote(id)}`)),
    /** Your machines, the newest first (`labels`: `{ task: 'fix' }`). */
    list: async ({
      status,
      labels,
      name,
    }: { status?: string; labels?: Record<string, string>; name?: string } = {}) => {
      const page = await http<{ _embedded: { machines: MachineCard[] } }>('GET', MACHINES, {
        query: {
          status,
          name,
          labels: labels
            ? Object.entries(labels)
                .map(([key, value]) => `${key}=${value}`)
                .join(',')
            : undefined,
          limit: 100,
        },
      })
      return page._embedded.machines.map((card) => machineOf(http, card))
    },
    /** Apps put online in one call: built, started and kept at a URL of their name. */
    deployments: deploymentsOf(http),
    /** Pages online at once, with no machine: versions, people and a small database each. */
    artifacts: artifactsOf(http),
    /** Everything of yours at a public address, and a password on any of it. */
    urls: urlsOf(http),
    templates: {
      /** Builds a template from an image or a Dockerfile, and waits until it is ready (or throws why it failed). */
      create: async (template: {
        name: string
        image?: string
        dockerfile?: string
        /** `wasm` builds a Dockerfile FROM debian or alpine (RUN and ENV only) for wasm machines. */
        runtime?: 'container' | 'wasm'
        /** A wasm machine's disk lives in its memory: give a big install room. */
        memoryMiB?: number
      }) => {
        let card = await http<TemplateCard>('POST', '/api/v1/templates', { body: template })
        while (card.status === 'building')
          card = await http<TemplateCard>('GET', `/api/v1/templates/${quote(template.name)}`, {
            query: { wait: 25 },
          })
        if (card.status === 'failed') throw new Error(`template ${template.name} failed to build: ${card.error ?? ''}`)
        return card
      },
      list: async () =>
        (await http<{ _embedded: { templates: TemplateCard[] } }>('GET', '/api/v1/templates'))._embedded.templates,
      delete: (name: string) => http('DELETE', `/api/v1/templates/${quote(name)}`),
    },
  }
}

export type LoanerClient = ReturnType<typeof loanerClient>
