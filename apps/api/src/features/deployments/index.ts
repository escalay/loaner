/**
 * Deployments: an app put online in one call, the way `wrangler deploy` or `netlify deploy` does it. Code from an
 * upload, a git repository or a folder on a machine goes onto a machine of its own (from the `node` template), is
 * installed, built and started as its files say (pipeline.ts, detect.ts), and its port is shared at a public URL.
 * Deploying a name again builds the new version beside the old one, which keeps serving until the new one is ready;
 * a newer deploy of a name supersedes one still building.
 */
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { createHash } from 'node:crypto'
import {
  HAL_JSON,
  LinksSchema,
  linksOf,
  migrate,
  originOf,
  problemResponses,
  ProblemError,
  randomLetters,
} from '../../kit/index.js'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { applyWait, retryAfter, waitQuery, waitSeconds } from '../../kit/streams/index.js'
import { MAX_ARCHIVE_BYTES } from '../files/routes.js'
import { text } from '../files/shell.js'
import { isShareName, portHosts, shareAs, shareUrl, unshareName } from '../ports/share.js'
import { commandsRepo } from '../commands/repo.js'
import { templatesRepo } from '../templates/repo.js'
import type { Feature } from '../index.js'
import { artifactsRepo } from '../artifacts/repo.js'
import { appDataAccess } from '../data/app.js'
import { runPipeline } from './pipeline.js'
import { superviseDeployments } from './supervisor.js'
import { deploymentsRepo } from './repo.js'
import {
  DEPLOYMENT_KINDS,
  DEPLOYMENT_STATUSES,
  DEPLOYMENT_STEPS,
  DEPLOYMENTS_MIGRATIONS,
  type DeploymentRow,
  type DeploymentSource,
} from './schema.js'

const TAG = 'Deployments'
export const PATH = '/api/v1/deployments'
/** Upload links: open to anyone holding one, since the link is the key (app.ts leaves this path open). */
export const UPLOADS = '/api/v1/uploads'
const UPLOAD_LINK_MINUTES = 60
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex')
/**
 * The command an agent or a person runs where the folder is: the loaner command packs it as git would, never .env.
 * The link is whole: a gateway in front (Yardhand 0.6.7 and later) leaves it as it is, since the API document marks
 * the upload route open (`security: []`).
 */
const sendCommand = (url: string) =>
  `npx -y loaner-sdk deploy <folder> --upload '${url}'   (or: tar -czf - --exclude=node_modules --exclude=.git --exclude='.env*' -C <folder> . | curl -fsS -T - -H 'content-type: application/gzip' '${url}')`
const DEFAULT_LOG_LINES = 40
const MAX_LOG_LINES = 1_000
/** How far back the last lines of a log are looked for. */
const LOG_TAIL_BYTES = 256_000

const LogSchema = z.object({
  command: z.string().openapi({ description: 'The command that wrote it: its whole output reads with read_output.' }),
  state: z.string().openapi({ description: 'running, exited, killed, timed_out or lost.' }),
  exitCode: z.number().int().nullable(),
  endReason: z.string().nullable(),
  lines: z.string().openapi({ description: 'Its last lines.' }),
  nextOffset: z.number().int().openapi({ description: 'Where its output ends now: read on from here.' }),
  _links: LinksSchema,
})
const PREVIEW_TTL_MINUTES = 120
/** A deployment's machine memory by default: enough for a Next.js or Astro build with images to optimise. */
const DEFAULT_DEPLOY_MEMORY_MIB = 2048

const NAME_RULE =
  'a name is 3 to 40 lower-case letters, digits and dashes (24 or more need a dash), not a reserved word like "api" or "www", e.g. "docs-site"'
const name = z.string().refine(isShareName, NAME_RULE).openapi({
  description: 'Its name, and its URL’s: 3 to 40 lower-case letters, digits and dashes, e.g. "docs-site".',
})

const DeploymentSchema = z
  .object({
    name: z.string(),
    kind: z
      .enum(DEPLOYMENT_KINDS)
      .openapi({ description: '`preview`: stops after `ttlMinutes` idle. `app`: keeps running until deleted.' }),
    status: z.enum(DEPLOYMENT_STATUSES).openapi({
      description:
        '`waiting` for its upload (PUT _links.upload), `building` (follow it with `?wait=25`), `ready` (served at `url`), `failed` (`step` and `error` say why; a version that served before still does).',
    }),
    step: z.enum(DEPLOYMENT_STEPS).nullable().openapi({ description: 'The step it is at, or failed at.' }),
    error: z.string().nullable().openapi({ description: 'Why it failed, with the end of the failing step’s output.' }),
    framework: z
      .string()
      .nullable()
      .openapi({ description: 'What it was taken to be: next, astro, vite, node, static or loaner.json.' }),
    url: z.string().nullable().openapi({ description: 'Where it is served, once ready: anyone with it can open it.' }),
    machine: z.string().nullable().openapi({ description: 'The machine it is served from.' }),
    port: z.number().int().nullable(),
    source: z
      .string()
      .openapi({ description: 'Where its code came from: an upload, a git URL and ref, or a machine’s folder.' }),
    env: z.array(z.string()).openapi({ description: 'The names of its environment variables (never their values).' }),
    data: z.boolean().openapi({ description: 'Whether it has a database of its own, kept across deploys.' }),
    ttlMinutes: z.number().int().nullable(),
    memoryMiB: z.number().int().openapi({ description: 'The memory its machine has, for its build and its app.' }),
    upload: z
      .object({
        url: z.string().openapi({ description: 'PUT a tar.gz of the app’s folder here; no key needed.' }),
        expiresAt: z.string().openapi({ description: 'It works until then (an hour), as often as you send to it.' }),
        send: z.string().openapi({ description: 'The command that sends a folder there, run where the folder is.' }),
      })
      .optional()
      .openapi({
        description:
          'With `upload: true`, and only in the answer that made it: a link to send the code to from any computer, with no key. `GET` on it follows the deployment.',
      }),
    createdAt: z.string(),
    updatedAt: z.string(),
    _links: LinksSchema,
  })
  .openapi('Deployment', { description: 'An app built, started and served from a machine of its own.' })

const CreateSchema = z
  .object({
    name,
    git: z
      .object({
        url: z
          .string()
          .url()
          .openapi({ description: 'An https git URL.', example: 'https://github.com/honojs/starter.git' }),
        ref: z
          .string()
          .max(200)
          .optional()
          .openapi({ description: 'A branch or tag (default: the repository’s default).' }),
        path: z
          .string()
          .max(300)
          .regex(/^[\w.-]+(\/[\w.-]+)*$/, 'a folder inside the repository, e.g. "apps/web"')
          .optional()
          .openapi({ description: 'The app’s folder inside the repository, for a monorepo (default: its top).' }),
        token: z.string().max(500).optional().openapi({
          description: 'For a private repository: used for this clone only, never kept.',
        }),
      })
      .optional()
      .openapi({ description: 'Deploy a git repository.' }),
    machine: z
      .object({
        id: z.string().openapi({ description: 'A machine of yours, by id or name.' }),
        path: z.string().default('~/app').openapi({ description: 'The app’s folder on it (default ~/app).' }),
      })
      .optional()
      .openapi({ description: 'Deploy a folder from one of your machines (node_modules is left out).' }),
    kind: z.enum(DEPLOYMENT_KINDS).default('preview').openapi({
      description:
        '`preview` (the default) stops after `ttlMinutes` idle. `app` keeps running until it is deleted: its machine never idles out. Either way its app is started again when it exits or after a Loaner restart.',
    }),
    upload: z.boolean().optional().openapi({
      description: 'Upload the code next: the answer’s `_links.upload` takes a tar.gz of the folder (PUT).',
    }),
    env: z
      .record(z.string(), z.string())
      .optional()
      .openapi({ description: 'Environment for its build and start; PORT and HOST are set for it.' }),
    password: z.string().min(4).max(200).optional().openapi({
      description:
        'Ask whoever opens it for this password, from its first moment. Kept for the next deploys of the name; PUT /api/v1/urls/{name}/password changes it, DELETE takes it off.',
    }),
    data: z.boolean().optional().openapi({
      description:
        'Give its server a small document database that outlives every deploy, unlike files it writes: sets LOANER_DATA_URL and LOANER_DATA_TOKEN, which `dataClient()` from `loaner-sdk/data` reads. Kept for the next deploys of the name; false takes the access away.',
    }),
    ttlMinutes: z
      .number()
      .int()
      .min(5)
      .max(1440)
      .optional()
      .openapi({
        description: `A preview stops after this long idle (default ${PREVIEW_TTL_MINUTES}); visits to its URL count as use.`,
      }),
    memoryMiB: z.number().int().min(256).optional().openapi({
      description:
        'Its machine’s memory, for a build that needs more (default: the server’s DEPLOY_MEMORY_MIB, 2048; at most its largest machine). Kept for the next deploys of the name.',
    }),
  })
  .refine((input) => [input.git, input.machine, input.upload].filter(Boolean).length === 1, {
    message: 'Give one source: git, machine, or upload: true.',
  })
  .openapi('DeploymentInput', { description: 'What to deploy, and from where.' })

const ok = <Schema extends z.ZodTypeAny>(description: string, schema: Schema) => ({
  content: { [HAL_JSON]: { schema } },
  description,
})
const params = z.object({ name })

const routes = {
  create: createRoute({
    method: 'post',
    path: PATH,
    operationId: 'createDeployment',
    tags: [TAG],
    summary: 'Deploy an app',
    description:
      'Puts an app online: its code from a git repository, a folder on one of your machines, or an upload (`upload: true`: answers 201 with `upload.url`, a link that takes the folder with no key, and `upload.send`, the command that sends it), on a machine of its own. Loaner reads what to run from its files (`loaner.json`, else package.json: Next.js, Astro, Vite, or a `start` script; a plain `index.html` is served as it is), installs with its lockfile’s manager, builds, starts it on $PORT and serves it at a URL of its name. Answers 202 (201 for an upload); `GET _links.self?wait=25` until `status` is `ready` (its `url`) or `failed`. The same name again deploys a new version at the same URL: the old one serves until the new one is ready.',
    request: { body: { required: true, content: { 'application/json': { schema: CreateSchema } } } },
    responses: {
      201: ok('Waiting for its upload (`upload: true`): `upload.url` takes the code.', DeploymentSchema),
      202: ok('Deploying.', DeploymentSchema),
      ...problemResponses(400, 401, 404, 409),
    },
  }),
  upload: createRoute({
    method: 'put',
    path: `${PATH}/{name}/archive`,
    operationId: 'uploadDeployment',
    tags: [TAG],
    summary: 'Upload code to deploy',
    description: `A tar.gz of the app's folder (its files at the top, node_modules left out), at most ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB: the deployment builds it. Answers 202, like a create.`,
    request: {
      params,
      body: {
        required: true,
        content: { 'application/gzip': { schema: z.string().openapi({ format: 'binary' }) } },
      },
    },
    responses: { 202: ok('Deploying it.', DeploymentSchema), ...problemResponses(400, 401, 404, 413) },
  }),
  send: createRoute({
    method: 'put',
    path: `${UPLOADS}/{token}`,
    operationId: 'sendToUploadLink',
    tags: [TAG],
    summary: 'Send code to an upload link',
    description: `The link a deploy with \`upload: true\` answers (\`upload.url\`), for the computer the folder is on: no key, since the link is one. A tar.gz of the app's folder (its files at the top), at most ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB; \`npx loaner-sdk deploy <folder> --upload <url>\` packs and sends it. Sending again within the hour deploys a new version. Answers 202 with the deployment.`,
    security: [],
    request: {
      params: z.object({ token: z.string().openapi({ description: 'The end of the upload link.' }) }),
      body: {
        required: true,
        content: { 'application/gzip': { schema: z.string().openapi({ format: 'binary' }) } },
      },
    },
    responses: { 202: ok('Deploying it.', DeploymentSchema), ...problemResponses(400, 404, 413) },
  }),
  follow: createRoute({
    method: 'get',
    path: `${UPLOADS}/{token}`,
    operationId: 'followUploadLink',
    tags: [TAG],
    summary: 'Follow a deploy by its upload link',
    description:
      'The deployment the link sends to, with no key: `?wait=25` answers once it is no longer building (its `url`, or `failed` with `step` and `error`).',
    security: [],
    request: {
      params: z.object({ token: z.string().openapi({ description: 'The end of the upload link.' }) }),
      query: z.object({ wait: waitQuery }),
    },
    responses: { 200: ok('The deployment.', DeploymentSchema), ...problemResponses(404) },
  }),
  list: createRoute({
    method: 'get',
    path: PATH,
    operationId: 'listDeployments',
    tags: [TAG],
    summary: 'Deployments',
    description: 'Your deployments, the most recently changed first.',
    responses: {
      200: ok(
        'The deployments.',
        z
          .object({
            count: z.number().int(),
            _embedded: z.object({ deployments: z.array(DeploymentSchema) }),
            _links: LinksSchema,
          })
          .openapi('DeploymentList', { description: 'Deployments.' }),
      ),
      ...problemResponses(401),
    },
  }),
  get: createRoute({
    method: 'get',
    path: `${PATH}/{name}`,
    operationId: 'getDeployment',
    tags: [TAG],
    summary: 'One deployment',
    description: 'A deployment and how far it got. With `?wait=25` it answers as soon as a build in progress ends.',
    request: { params, query: z.object({ wait: waitQuery }) },
    responses: { 200: ok('The deployment.', DeploymentSchema), ...problemResponses(401, 404) },
  }),
  logs: createRoute({
    method: 'get',
    path: `${PATH}/{name}/logs`,
    operationId: 'getDeploymentLogs',
    tags: [TAG],
    summary: 'A deployment’s logs',
    description: [
      'Its build log (source, install and build, each step with its state and last lines) and its running app’s log, apart.',
      '- `of=build` or `of=app` answers only that one; `lines` sets how many last lines each shows (40 by default).',
      '- The app’s `nextOffset` and `_links.output` read on from there (`GET /api/v1/commands/{id}/output?offset=`); the same URL with `Accept: text/event-stream` follows it live (`_links.follow` starts at its end, like `tail -f`).',
    ].join('\n'),
    request: {
      params,
      query: z.object({
        of: z.enum(['all', 'build', 'app']).default('all').openapi({ description: 'Which log: build, app, or both.' }),
        lines: z.coerce
          .number()
          .int()
          .min(1)
          .max(MAX_LOG_LINES)
          .default(DEFAULT_LOG_LINES)
          .openapi({ description: `How many last lines of each to show (at most ${MAX_LOG_LINES}).` }),
      }),
    },
    responses: {
      200: ok(
        'Its logs.',
        z
          .object({
            build: z
              .array(LogSchema.extend({ step: z.string() }))
              .openapi({ description: 'Each build step, in order.' }),
            app: LogSchema.nullable().openapi({
              description: 'The running app’s own output, once it started: null before, or when `of=build`.',
            }),
            _links: LinksSchema,
          })
          .openapi('DeploymentLogs', { description: 'A deployment’s build log and its running app’s log.' }),
      ),
      ...problemResponses(400, 401, 404),
    },
  }),
  remove: createRoute({
    method: 'delete',
    path: `${PATH}/{name}`,
    operationId: 'deleteDeployment',
    tags: [TAG],
    summary: 'Take a deployment down',
    description: 'Stops its machine (its URL answers 404 from then on) and forgets it, its database included.',
    request: { params },
    responses: { 204: { description: 'Taken down.' }, ...problemResponses(401, 404) },
  }),
}

interface LogPart {
  command: string
  state: string
  exitCode: number | null
  endReason: string | null
  lines: string
}
/** One log as text: a header with how it stands, then its last lines. */
const section = (title: string, part: LogPart) => {
  const how =
    part.state === 'exited' ? `exited ${part.exitCode}` : `${part.state}${part.endReason ? `: ${part.endReason}` : ''}`
  return `--- ${title} (${how}, ${part.command})\n${part.lines || '(no output)'}`
}

const sourceOf = (source: DeploymentSource) =>
  source.type === 'git'
    ? `${source.url}${source.path ? ` ${source.path}` : ''}${source.ref ? ` (${source.ref})` : ''}`
    : source.type === 'machine'
      ? `${source.machine}:${source.path}`
      : 'an upload'

type Card = z.infer<typeof DeploymentSchema>

const line = (d: Card) =>
  `${d.name} · ${d.kind} · ${d.status}${d.step && d.status !== 'ready' ? ` at ${d.step}` : ''}${d.framework ? ` · ${d.framework}` : ''}${d.url ? ` · ${d.url}` : ''}${d.env.length ? ` · env ${d.env.join(', ')}` : ''}`

const tools: McpTool[] = [
  mcpTool({
    name: 'deploy_app',
    title: 'Deploy an app',
    description:
      'Puts a web app or repository online at a URL of its name, built, started and kept running on a machine of its own. Code from a git repository (git: url, ref, path for a monorepo folder, token for a private one) or a folder on one of your machines (write the app there first, e.g. ~/app). What runs comes from its files: loaner.json (install, build, start or static, port), else package.json (Next.js, Astro and Vite need nothing; otherwise a "start" script that listens on $PORT on 0.0.0.0); a plain index.html is served as it is. Pass the variables it reads in env. kind "app" keeps it online until deleted; a preview (the default) stops after 2 idle hours. The same name again deploys a new version at the same URL. Answers at once: get_deployment with wait 25 until ready (its url) or failed (step and error say why; deployment_logs has each step). The deploy-an-app prompt walks through it.',
    input: z.object({
      name: z.string().describe('Its name, and its URL’s: 3 to 40 lower-case letters, digits and dashes.'),
      machine: z.string().optional().describe('A machine of yours (id or name) with the app’s folder on it.'),
      path: z
        .string()
        .optional()
        .describe(
          'The app’s folder: on that machine (default ~/app), or inside the git repository (a monorepo’s apps/web).',
        ),
      upload: z
        .boolean()
        .optional()
        .describe(
          'For a folder on the computer you or the user work on (not a Loaner machine): answers a link and the one command that sends the folder there, run where the folder is. No key or git token needed.',
        ),
      git: z.string().optional().describe('An https git URL to deploy instead.'),
      ref: z.string().optional().describe('The git branch or tag (default: the repository’s default).'),
      env: z.record(z.string(), z.string()).optional().describe('Environment for its build and start.'),
      password: z
        .string()
        .optional()
        .describe(
          'Ask whoever opens it for this password (4 characters or more); the app needs no change. lock_url does it later.',
        ),
      data: z
        .boolean()
        .optional()
        .describe(
          'true gives its server a small database that outlives every deploy (files it writes don’t): dataClient() from loaner-sdk/data. db_query and db_write reach it by the deployment’s name.',
        ),
      kind: z
        .enum(DEPLOYMENT_KINDS)
        .optional()
        .describe('preview (the default): stops after 2 idle hours. app: keeps running until delete_deployment.'),
      memoryMiB: z
        .number()
        .int()
        .optional()
        .describe('Its machine’s memory, when a build ran out (the failure says what to ask for). Default 2048.'),
    }),
    annotations: { openWorldHint: true },
    cli: {
      name: 'deployment create',
      examples: [
        { run: 'deployment create --name docs-site --git https://github.com/honojs/starter.git', about: 'From git' },
        { run: 'deployment create --name focus --machine <machine> --path ~/app', about: 'From a machine' },
      ],
    },
    call: ({ name: deploymentName, machine, path, git, ref, env, kind, memoryMiB, upload, data, password }) => ({
      method: 'POST',
      path: PATH,
      body: {
        name: deploymentName,
        ...(git ? { git: { url: git, ...(ref ? { ref } : {}), ...(path ? { path } : {}) } } : {}),
        ...(machine ? { machine: { id: machine, path: path ?? '~/app' } } : {}),
        ...(upload ? { upload: true } : {}),
        ...(env ? { env } : {}),
        ...(data === undefined ? {} : { data }),
        ...(password ? { password } : {}),

        ...(kind ? { kind } : {}),
        ...(memoryMiB ? { memoryMiB } : {}),
      },
    }),
    summarize: (d: Card) =>
      d.upload
        ? `${line(d)}\nNow send the folder from the computer it is on (the link works for an hour, no key needed; never print .env files):\n${d.upload.send}\nReplace <folder> with the app's folder. That command waits and prints the URL; or get_deployment "${d.name}" with wait 25 until it is ready or failed.`
        : `${line(d)}\nget_deployment "${d.name}" with wait 25 until it is ready or failed.`,
  }),
  mcpTool({
    name: 'get_deployment',
    title: 'One deployment',
    description:
      'A deployment and how far it got: with wait it answers as soon as its build ends. Ready: its url. Failed: step and error (the end of the failing step’s output); deployment_logs has more.',
    input: z.object({
      name: z.string().describe('The deployment’s name.'),
      wait: z
        .number()
        .int()
        .min(0)
        .max(25)
        .optional()
        .describe('Seconds to wait for a build in progress (at most 25).'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: {
      name: 'deployment view',
      examples: [{ run: 'deployment view docs-site --wait 25', about: 'Until it is up' }],
    },
    call: ({ name: deploymentName, wait }) => ({
      path: `${PATH}/${encodeURIComponent(deploymentName)}`,
      query: wait === undefined ? {} : { wait },
    }),
    summarize: (d: Card) => [line(d), d.error ?? ''].filter(Boolean).join('\n'),
  }),
  mcpTool({
    name: 'list_deployments',
    title: 'Deployments',
    description: 'Your deployments, with their status and URL.',
    input: z.object({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'deployment list', examples: [{ run: 'deployment list', about: 'Everything deployed' }] },
    call: () => ({ path: PATH }),
    summarize: (page: { _embedded: { deployments: Card[] } }) =>
      page._embedded.deployments.map(line).join('\n') || 'No deployments yet. deploy_app makes one.',
  }),
  mcpTool({
    name: 'deployment_logs',
    title: 'A deployment’s logs',
    description:
      'Its build log (source, install, build: each step’s state and last lines) and its running app’s own output, apart. of: "build" or "app" for one; lines for more (40 by default). Read on or follow with read_output and the command it names.',
    input: z.object({
      name: z.string().describe('The deployment’s name.'),
      of: z.enum(['all', 'build', 'app']).optional().describe('Which log: build, app, or both (the default).'),
      lines: z.number().int().min(1).max(MAX_LOG_LINES).optional().describe('How many last lines of each (40).'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: {
      name: 'deployment logs',
      examples: [
        { run: 'deployment logs docs-site --of build', about: 'Why its build failed' },
        { run: 'deployment logs docs-site --of app --lines 200', about: 'What the running app printed' },
      ],
    },
    call: ({ name: deploymentName, of, lines }) => ({
      path: `${PATH}/${encodeURIComponent(deploymentName)}/logs`,
      query: { ...(of ? { of } : {}), ...(lines ? { lines: String(lines) } : {}) },
    }),
    summarize: (logs: { build: (LogPart & { step: string })[]; app: LogPart | null }) =>
      [...logs.build.map((part) => section(part.step, part)), ...(logs.app ? [section('app', logs.app)] : [])].join(
        '\n\n',
      ) || 'No output yet.',
  }),
  mcpTool({
    name: 'delete_deployment',
    title: 'Take a deployment down',
    description: 'Stops its machine (its URL answers 404 from then on) and forgets it, its database included.',
    input: z.object({ name: z.string().describe('The deployment’s name.') }),
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    cli: { name: 'deployment delete', examples: [{ run: 'deployment delete docs-site', about: 'Take it down' }] },
    call: ({ name: deploymentName }) => ({ method: 'DELETE', path: `${PATH}/${encodeURIComponent(deploymentName)}` }),
    summarize: () =>
      'Taken down: its URL answers 404 now, and its machine is stopped (list_machines shows it as stopped; nothing else to delete).',
  }),
]

export const feature: Feature = {
  name: 'deployments',
  tag: {
    name: TAG,
    description: 'Apps put online in one call: built, started and shared from a machine of their own.',
  },
  migrations: DEPLOYMENTS_MIGRATIONS,
  register: async (app, { db, env, flags, parts }) => {
    await migrate(db, 'deployments', DEPLOYMENTS_MIGRATIONS)
    const repo = deploymentsRepo(db)
    const templates = templatesRepo(db)
    const hosts = portHosts({ template: env.PORTS_HOST, domain: env.PORTS_DOMAIN })
    const { maxMemoryMiB } = parts.machines.limits
    /** What a deployment's machine gets unless it asks: builds need more than a plain machine's default. */
    const deployMemory = Math.min(Number(env.DEPLOY_MEMORY_MIB ?? DEFAULT_DEPLOY_MEMORY_MIB), maxMemoryMiB)
    superviseDeployments({ repo, pool: parts.machines, commands: parts.commands, records: commandsRepo(db) })
    /** Each name's newest deploy: an older one still building stops at its next step. */
    const generations = new Map<string, number>()

    const visible = async (c: Parameters<typeof parts.access.canSee>[0], deploymentName: string) => {
      const row = await repo.get(deploymentName)
      if (!row || !parts.access.canSee(c, row.owner))
        throw new ProblemError('not_found', { detail: `No deployment "${deploymentName}". GET ${PATH} lists them.` })
      return row
    }

    const cardOf = (origin: string, row: DeploymentRow): Card => ({
      name: row.name,
      kind: row.kind,
      status: row.status,
      step: row.step,
      error: row.error,
      framework: row.framework,
      url: row.slug ? shareUrl(origin, row.slug, hosts, env.PUBLIC_HOST) : null,
      machine: row.machineId,
      port: row.port,
      source: sourceOf(row.source),
      env: Object.keys(row.env),
      data: row.dataToken !== null,
      ttlMinutes: row.ttlMinutes,
      memoryMiB: row.memoryMiB ?? deployMemory,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      _links: linksOf(origin, {
        self: `${PATH}/${row.name}`,
        // `result` tells an agent's client to read the card when it is done, never to deploy again
        ...(row.status === 'building' ? { wait: `${PATH}/${row.name}?wait=25`, result: `${PATH}/${row.name}` } : {}),
        ...(row.source.type === 'archive' ? { upload: `${PATH}/${row.name}/archive` } : {}),
        logs: `${PATH}/${row.name}/logs`,
        ...(row.machineId ? { machine: `/api/v1/machines/${row.machineId}` } : {}),
        list: PATH,
      }),
    })

    /** The start command of the version serving now, on its machine: not one of a build a new deploy supersedes. */
    const servingStart = async (row?: DeploymentRow) => {
      const start = row?.commands.start
      return start && (await commandsRepo(db).get(start))?.machineId === row?.machineId ? start : undefined
    }

    /** The access its server needs to its database: the token it had, so the version serving now keeps working. */
    const dataFor = async (wanted: boolean, existing?: DeploymentRow) => {
      if (!wanted) return undefined
      if (!(await flags.isOn('artifacts', {})))
        throw new ProblemError('forbidden', {
          detail: 'Databases are switched off on this server: its owner turns on the feature "artifacts".',
        })
      const publicHost = env.PUBLIC_HOST && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(env.PUBLIC_HOST)
      const origin = env.DATA_ORIGIN ?? (publicHost ? `https://${env.PUBLIC_HOST}` : undefined)
      if (!origin)
        throw new ProblemError('unprocessable', {
          detail:
            'An app’s machine can’t reach this server at localhost: set PUBLIC_HOST, or DATA_ORIGIN (http://host.docker.internal:4400 on your own computer).',
        })
      const made = appDataAccess(origin)
      const token = existing?.env.LOANER_DATA_TOKEN
      return token && existing.dataToken
        ? { hash: existing.dataToken, env: { ...made.env, LOANER_DATA_TOKEN: token } }
        : made
    }

    /** Starts a deploy of this row in the background; a newer one of the same name supersedes it. */
    const deploy = (row: DeploymentRow, extra: { archive?: Uint8Array; gitToken?: string } = {}) => {
      const generation = (generations.get(row.name) ?? 0) + 1
      generations.set(row.name, generation)
      void runPipeline(
        {
          memoryMiB: deployMemory,
          maxMemoryMiB,
          pool: parts.machines,
          commands: parts.commands,
          repo,
          templates,
          // Its name moves to the new machine only now, once the new version answers
          share: (machineId, port) => shareAs(db, row.name, machineId, port),
        },
        { row, ...extra, isCurrent: () => generations.get(row.name) === generation },
      )
    }

    const create: RouteHandler<typeof routes.create> = async (c) => {
      const input = c.req.valid('json')
      const owner = parts.access.ownerFor(c)
      if (input.memoryMiB && input.memoryMiB > maxMemoryMiB)
        throw new ProblemError('bad_request', {
          detail: `memoryMiB ${input.memoryMiB} is more than this server gives a machine (${maxMemoryMiB}).`,
        })
      const existing = await repo.get(input.name)
      if ((existing && !parts.access.canSee(c, existing.owner)) || (await artifactsRepo(db).get(input.name)))
        throw new ProblemError('conflict', { detail: `"${input.name}" is taken. Pick another name.` })
      if (input.machine) {
        const named = input.machine.id
        const source = (await parts.machines.row(named)) ?? (await parts.machines.named(named))
        if (!source || !parts.access.canSee(c, source.owner) || source.status !== 'running')
          throw new ProblemError('not_found', {
            detail: `No running machine ${named} of yours: list_machines shows them.`,
          })
        input.machine.id = source.id
      }
      const source: DeploymentSource = input.git
        ? {
            type: 'git',
            url: input.git.url,
            ...(input.git.ref ? { ref: input.git.ref } : {}),
            ...(input.git.path ? { path: input.git.path } : {}),
          }
        : input.machine
          ? { type: 'machine', machine: input.machine.id, path: input.machine.path }
          : { type: 'archive' }
      const dataAccess = await dataFor(input.data ?? Boolean(existing?.dataToken), existing)
      const at = new Date().toISOString()
      const serving = await servingStart(existing)
      const row: DeploymentRow = {
        name: input.name,
        kind: input.kind,
        owner,
        status: input.upload ? 'waiting' : 'building',
        step: input.upload ? 'upload' : 'machine',
        error: null,
        framework: existing?.framework ?? null,
        // A version that serves now goes on serving until this one is ready
        machineId: existing?.machineId ?? null,
        slug: existing?.slug ?? null,
        port: existing?.port ?? null,
        source,
        env: { ...input.env, ...dataAccess?.env },
        dataToken: dataAccess?.hash ?? null,
        ttlMinutes: input.kind === 'preview' ? (input.ttlMinutes ?? PREVIEW_TTL_MINUTES) : null,
        memoryMiB: input.memoryMiB ?? existing?.memoryMiB ?? null,
        uploadToken: existing?.uploadToken ?? null,
        uploadExpires: existing?.uploadExpires ?? null,
        // The serving version's app stays supervised, and its log readable, until the new one takes over
        commands: serving ? { start: serving } : {},
        startCmd: existing?.startCmd ?? null,
        createdAt: existing?.createdAt ?? at,
        updatedAt: at,
      }
      // An upload gets a link to send the code to from wherever it is, with no key: only its hash is kept
      const token = input.upload ? randomLetters(32) : undefined
      if (token) {
        row.uploadToken = hashOf(token)
        row.uploadExpires = new Date(Date.now() + UPLOAD_LINK_MINUTES * 60_000).toISOString()
      }
      if (input.password) await parts.locks.set(row.name, input.password)
      if (existing) await repo.update(row.name, row)
      else await repo.insert(row)
      if (!input.upload) deploy(row, input.git?.token ? { gitToken: input.git.token } : {})
      retryAfter(c, 5)
      const origin = originOf(c)
      const card = cardOf(origin, row)
      if (token) {
        // On the server's own public address, whichever way it was called: through a gateway, `origin` is the
        // gateway's, which wants its own key
        const publicOrigin =
          env.PUBLIC_HOST && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(env.PUBLIC_HOST)
            ? `https://${env.PUBLIC_HOST}`
            : origin
        const url = `${publicOrigin}${UPLOADS}/${token}`
        card.upload = { url, expiresAt: row.uploadExpires!, send: sendCommand(url) }
      }
      // Waiting for code is done for now (201): an MCP client reads a 202 as a call still running, and its agent
      // would never see the link
      return c.json(card, token ? 201 : 202, { location: `${PATH}/${row.name}` })
    }

    /** Builds the code a request carries as a new version of `existing`: 202 and its card. */
    const accept = async (c: Context, existing: DeploymentRow) => {
      const bytes = new Uint8Array(await c.req.arrayBuffer())
      if (bytes.length > MAX_ARCHIVE_BYTES)
        throw new ProblemError('payload_too_large', {
          detail: `The upload is over ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB: leave node_modules and build output out.`,
        })
      if (bytes[0] !== 0x1f || bytes[1] !== 0x8b)
        throw new ProblemError('bad_request', { detail: 'Send a tar.gz of the app’s folder (its files at the top).' })
      const serving = await servingStart(existing)
      const row: DeploymentRow = {
        ...existing,
        status: 'building',
        step: 'machine',
        error: null,
        source: { type: 'archive' },
        // The serving version's app stays supervised until the new one takes over
        commands: serving ? { start: serving } : {},
        updatedAt: new Date().toISOString(),
      }
      await repo.update(row.name, row)
      deploy(row, { archive: bytes })
      retryAfter(c, 5)
      return c.json(cardOf(originOf(c), row), 202, { location: `${PATH}/${row.name}` })
    }

    const upload: RouteHandler<typeof routes.upload> = async (c) =>
      accept(c, await visible(c, c.req.valid('param').name)) as never

    /** The deployment an upload link sends to, while the link works. */
    const linked = async (token: string) => {
      const row = await repo.byUploadToken(hashOf(token))
      if (!row || !row.uploadExpires || Date.parse(row.uploadExpires) < Date.now())
        throw new ProblemError('not_found', {
          detail:
            'This upload link is unknown or has expired (each works for an hour): deploy again with upload: true for a new one.',
        })
      return row
    }

    const send: RouteHandler<typeof routes.send> = async (c) =>
      accept(c, await linked(c.req.valid('param').token)) as never

    const follow: RouteHandler<typeof routes.follow> = async (c) => {
      const { token } = c.req.valid('param')
      const seconds = waitSeconds(c, c.req.valid('query').wait)
      applyWait(c, seconds)
      let row = await linked(token)
      for (const until = Date.now() + seconds * 1000; row.status === 'building' && Date.now() < until;) {
        await new Promise((resolve) => setTimeout(resolve, 500))
        row = await linked(token)
      }
      if (row.status === 'building') retryAfter(c, 5)
      return c.json(cardOf(originOf(c), row), 200)
    }

    const list: RouteHandler<typeof routes.list> = async (c) => {
      const rows = await repo.list(parts.access.scope(c))
      const origin = originOf(c)
      return c.json(
        {
          count: rows.length,
          _embedded: { deployments: rows.map((row) => cardOf(origin, row)) },
          _links: linksOf(origin, { self: PATH }),
        },
        200,
      )
    }

    const get: RouteHandler<typeof routes.get> = async (c) => {
      const { name: deploymentName } = c.req.valid('param')
      const seconds = waitSeconds(c, c.req.valid('query').wait)
      applyWait(c, seconds)
      let row = await visible(c, deploymentName)
      for (const until = Date.now() + seconds * 1000; row.status === 'building' && Date.now() < until;) {
        await new Promise((resolve) => setTimeout(resolve, 500))
        row = await visible(c, deploymentName)
      }
      if (row.status === 'building') retryAfter(c, 5)
      return c.json(cardOf(originOf(c), row), 200)
    }

    const logs: RouteHandler<typeof routes.logs> = async (c) => {
      const { name: deploymentName } = c.req.valid('param')
      const { of, lines } = c.req.valid('query')
      const row = await visible(c, deploymentName)
      const origin = originOf(c)
      const records = commandsRepo(db)
      const logOf = async (command: string) => {
        const record = await records.get(command)
        const log = parts.commands.logOf(command)
        const size = log?.size ?? 0
        const from = Math.max(0, size - LOG_TAIL_BYTES)
        const read = log && size ? text((await log.read(from, LOG_TAIL_BYTES)).bytes) : ''
        // A cut-off first line is dropped, unless it is the only one
        const all = read.replace(/\n$/, '').split('\n')
        const whole = from === 0 || all.length === 1 ? all : all.slice(1)
        const output = `/api/v1/commands/${command}/output`
        return {
          command,
          state: record?.state ?? 'lost',
          exitCode: record?.exitCode ?? null,
          endReason: record?.endReason ?? null,
          lines: read ? whole.slice(-lines).join('\n') : '',
          nextOffset: size,
          _links: linksOf(origin, { output: `${output}?offset=${size}`, follow: `${output}?offset=${size}` }),
        }
      }
      const { start, ...steps } = row.commands
      const build =
        of === 'app'
          ? []
          : await Promise.all(
              Object.entries(steps).map(async ([step, command]) => ({ step, ...(await logOf(command)) })),
            )
      const app = of === 'build' || !start ? null : await logOf(start)
      return c.json(
        {
          build,
          app,
          _links: linksOf(origin, { self: `${PATH}/${row.name}/logs`, deployment: `${PATH}/${row.name}` }),
        },
        200,
      )
    }

    const remove: RouteHandler<typeof routes.remove> = async (c) => {
      const { name: deploymentName } = c.req.valid('param')
      const row = await visible(c, deploymentName)
      // A build still running stops at its next step; the machine it serves from stops now
      generations.set(row.name, (generations.get(row.name) ?? 0) + 1)
      // Gone from the records first, so nothing starts its app again while its machine stops
      await repo.remove(row.name)
      await unshareName(db, row.name)
      parts.data.remove(row.name)
      await parts.locks.remove(row.name)
      if (row.machineId)
        await parts.machines
          .stop(row.machineId, 'requested', `its deployment ${row.name} was taken down`)
          .catch(() => undefined)
      return c.body(null, 204)
    }

    app.openapi(routes.create, create)
    app.openapi(routes.upload, upload)
    app.openapi(routes.send, send)
    app.openapi(routes.follow, follow)
    app.openapi(routes.list, list)
    app.openapi(routes.get, get)
    app.openapi(routes.logs, logs)
    app.openapi(routes.remove, remove)
  },
  tools,
  samples: async () => ({
    deploy_app: { name: 'sample-site', git: 'https://github.com/honojs/starter.git' },
    get_deployment: { name: 'sample-site', wait: 0 },
    list_deployments: {},
    deployment_logs: { name: 'sample-site' },
    delete_deployment: { name: 'sample-site' },
  }),
}
