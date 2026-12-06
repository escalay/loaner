/** The machines routes as OpenAPI contracts: paths, parameters, bodies and answers. */
import { createRoute, z } from '@hono/zod-openapi'
import { RUNTIMES } from '../../drivers/index.js'
import { NETWORK_MODES, RULE } from '../../drivers/policy.js'
import { MAX_FORKS } from './pool.js'
import { LABEL_KEY, LABEL_VALUE, MAX_LABELS, STOP_REASONS } from './schema.js'
import { cursorQuery, HAL_JSON, limitQuery, LinksSchema, pageSchema, problemResponses } from '../../kit/index.js'

export const PATH = '/api/v1/machines'
export const TAG = 'Machines'

const rule = z
  .string()
  .max(260)
  .regex(RULE, 'a rule is a name (github.com), *.name, an address or CIDR, with an optional :port')
export const NetworkSchema = z
  .object({
    mode: z.enum(NETWORK_MODES).openapi({
      description:
        '`open` (default): the internet, never the box’s LAN, loopback or cloud metadata. `allowlist`: only what `allow` names. `off`: no network at all (fixed when it boots).',
    }),
    allow: z
      .array(rule)
      .max(100)
      .optional()
      .openapi({
        description:
          'What it may reach: `github.com`, `*.pypi.org`, `140.82.121.3`, `10.0.0.0/8`, each with an optional `:443`.',
        example: ['*.github.com', 'deb.debian.org:80'],
      }),
    deny: z.array(rule).max(100).optional().openapi({ description: 'What it may never reach; wins over allow.' }),
  })
  .openapi('Network', { description: 'What a machine may reach over the network.' })

export const CapabilitiesSchema = z
  .object({
    runtime: z.enum(RUNTIMES),
    arch: z.string().openapi({
      description:
        'The CPU architecture its programs are built for (`uname -m`): `x86_64` or `aarch64` (`mixed` when its engines differ). A binary built on one runs only on the same.',
    }),
    kernel: z.enum(['own', 'shared']).openapi({
      description: '`own`: each machine runs its own Linux kernel; `shared`: machines share their host’s (containers).',
    }),
    fuse: z.boolean().openapi({ description: 'Whether a machine can mount FUSE filesystems (sshfs, bindfs, rclone).' }),
    fork: z.enum(['memory', 'files', 'none']).openapi({
      description: '`memory`: a fork copies running processes too; `files`: only its files; `none`: no fork.',
    }),
    snapshots: z.enum(['memory', 'files', 'none']).openapi({ description: 'What a snapshot keeps, the same way.' }),
    liveNetwork: z.boolean().openapi({ description: 'Whether its network rules change while it runs.' }),
    console: z.boolean().openapi({ description: 'Whether read_console has its boot and kernel messages.' }),
    templates: z
      .boolean()
      .openapi({ description: 'Whether machines can start from a template (`template` on create).' }),
    diskQuota: z
      .boolean()
      .openapi({ description: 'Whether its disk use is tracked and held to `diskMiB` (it stops past it).' }),
    egress: z.enum(['packets', 'proxy']).openapi({
      description:
        '`packets`: anything reaches out (TCP, UDP, DNS). `proxy`: only programs that use the HTTP proxy its environment names (curl, apt, pip, npm, git, Node fetch); a raw socket or a DNS lookup doesn’t get out.',
    }),
  })
  .openapi('Capabilities', { description: 'What a machine can do; a call it can’t answer is a 409 that says so.' })

export const MachineSchema = z
  .object({
    id: z.string().openapi({ example: 'mch_0mhz3k2bqtxyzabcdefgh' }),
    name: z.string().nullable().openapi({ description: 'One running machine’s at a time: find it again by name.' }),
    labels: z.record(z.string(), z.string()).openapi({ description: 'Its labels, to find it with `?labels=`.' }),
    ttlMinutes: z.number().int().openapi({ description: 'Minutes it may sit unused before it stops.' }),
    network: NetworkSchema.extend({ allow: z.array(z.string()), deny: z.array(z.string()) }),
    status: z.enum(['booting', 'running', 'stopped', 'lost']).openapi({
      description:
        '`running`: use it. `stopped`: deleted or idle too long. `lost`: it crashed or the server restarted (`endReason` says which); make a new one.',
    }),
    distro: z.string().openapi({ example: 'debian' }),
    memoryMiB: z.number().int(),
    cpus: z.number().int(),
    diskMiB: z
      .number()
      .int()
      .openapi({ description: 'The most it may write to its disk (where `capabilities.diskQuota`).' }),
    disk: z.object({ usedBytes: z.number().int().nullable(), limitBytes: z.number().int() }).nullable().openapi({
      description:
        'What it has written to its disk, as checked each minute, and its limit (null where its runtime can’t tell, or once it ended).',
    }),
    fromSnapshot: z.string().nullable().openapi({ description: 'The snapshot it started from, if any.' }),
    forkedFrom: z.string().nullable().openapi({ description: 'The machine it is a copy of, if it is a fork.' }),
    template: z.string().nullable().openapi({ description: 'The template it started from, if any.' }),
    runtime: z.enum(RUNTIMES).openapi({
      description:
        'What runs it: `wasm` (Linux compiled to wasm, in the API’s own process), later `container` or `vm`.',
    }),
    capabilities: CapabilitiesSchema,
    createdAt: z.string(),
    lastActiveAt: z.string(),
    expiresAt: z
      .string()
      .nullable()
      .openapi({ description: 'When it stops if nothing uses it; every call that touches it moves this on.' }),
    expiresInSeconds: z.number().int().nullable().openapi({
      description:
        'Seconds until then. A `machine.expiring` event comes first; PATCH `ttlMinutes`, or use it, to keep it.',
    }),
    endedAt: z.string().nullable(),
    stopReason: z.enum(STOP_REASONS).nullable().openapi({
      description:
        'Why it ended: `requested` (deleted), `idle` (unused past `ttlMinutes`), `boot_failed`, `crashed`, `server_restart`, `server_shutdown`, `disk_full` (it wrote past `diskMiB`).',
    }),
    endReason: z.string().nullable().openapi({ description: 'The same, in words.' }),
    memory: z
      .object({ totalMiB: z.number(), availableMiB: z.number() })
      .optional()
      .openapi({ description: 'Guest memory right now (on a single machine’s answer while it runs).' }),
    _links: LinksSchema,
  })
  .openapi('Machine', {
    description: 'A Linux machine (a container, or a kernel in wasm: see runtime) that commands run on.',
  })

const MachinePageSchema = pageSchema('MachinePage', 'machines', MachineSchema, 'Machines, the newest first.')

const labelKey = z.string().regex(LABEL_KEY, 'a label key is lowercase letters, digits and ._/- (up to 63)')
const labelValue = z.string().regex(LABEL_VALUE, 'a label value is up to 63 printable characters')
const tooMany = (labels: Record<string, unknown>) => Object.keys(labels).length <= MAX_LABELS
const LabelsSchema = z
  .record(labelKey, labelValue)
  .refine(tooMany, `at most ${MAX_LABELS} labels`)
  .openapi({ description: 'Labels to find it by later, e.g. `{"task": "fix-login", "agent": "a1"}`.' })
const ttlMinutes = z.number().int().min(1).max(1440)
const name = z.string().min(1).max(80)

const MachineInputSchema = z
  .object({
    name: name.optional().openapi({
      description:
        'A name to find it by. One running machine has a name at a time: asking for a taken one is a 409, unless `ifExists` is `return`.',
    }),
    ifExists: z.enum(['fail', 'return']).optional().openapi({
      description:
        '`return`: when a running machine already has this `name`, answer it (200) instead of a 409. Find-or-make in one call.',
    }),
    labels: LabelsSchema.optional(),
    network: NetworkSchema.optional(),
    distro: z
      .enum(['debian', 'alpine'])
      .optional()
      .openapi({ description: 'Debian 13 (default; apt) or Alpine (apk, smaller).' }),
    template: z.string().optional().openapi({
      description:
        'Start from this template (GET /api/v1/templates): an image or Dockerfile built once, with its tools ready. Container runtime only.',
      example: 'python-ml',
    }),
    runtime: z.enum(RUNTIMES).optional().openapi({
      description:
        'What runs it, among the ones this server has (GET /api/v1/runtimes): `wasm` (Linux compiled to wasm, memory forks) or `container` (a Docker container: native speed, file-only forks). Default: the server’s first. A snapshot always boots on its own runtime.',
    }),
    memoryMiB: z.number().int().min(128).max(16384).optional().openapi({ description: 'Guest memory (default 1024).' }),
    diskMiB: z.number().int().min(512).max(1_048_576).optional().openapi({
      description:
        'The most it may write to its disk (default 10240), where its runtime can tell (`capabilities.diskQuota`): a `machine.disk_low` event at 90%, and past it the machine stops (`stopReason: disk_full`).',
    }),
    cpus: z
      .number()
      .int()
      .min(1)
      .max(4)
      .optional()
      .openapi({ description: 'CPUs (default 1; more helps parallel builds).' }),
    ttlMinutes: ttlMinutes.optional().openapi({
      description:
        'Stop it after this long idle (default 120). Any call on it, or a command still running, counts as use.',
    }),
    fromSnapshot: z.string().optional().openapi({
      description:
        'Start as a copy of this snapshot (GET /api/v1/snapshots), with its files and installed tools; its distro, memory and CPUs come with it.',
    }),
  })
  .openapi('MachineInput', { description: 'What a new machine is like. Every field is optional.' })

const MachineChangeSchema = z
  .object({
    name: name.nullable().optional().openapi({ description: 'A new name, or null to drop it.' }),
    labels: z
      .record(labelKey, labelValue.nullable())
      .optional()
      .openapi({ description: 'Labels to set; a label set to null is removed, and the others stay as they are.' }),
    ttlMinutes: ttlMinutes.optional().openapi({
      description:
        'Minutes it may sit unused from now on (1 to 1440): raise it to keep a machine you will come back to.',
    }),
    network: NetworkSchema.optional().openapi({
      description:
        'New network rules, from its next connection on. `off` can’t be switched to or from on a running machine.',
    }),
  })
  .openapi('MachineChange', { description: 'What to change; fields left out stay as they are.' })

const ForkInputSchema = z
  .object({
    count: z
      .number()
      .int()
      .min(1)
      .max(MAX_FORKS)
      .optional()
      .openapi({
        description: `How many copies, 1 to ${MAX_FORKS}, and no more than the free machine slots (GET /api/v1/machines?status=running shows what runs). Leave it out when \`commands\` says.`,
      }),
    commands: z
      .array(z.string().min(1).max(100_000))
      .min(1)
      .max(MAX_FORKS)
      .optional()
      .openapi({
        description:
          'One shell command per copy, started as soon as it runs: copy 1 runs the first, and so on. Their count is the number of copies. Each slot answers with its `command`, as run_command does.',
        example: [
          "sed -i 's/a - b/a + b/' calc.py && python3 -m unittest",
          "sed -i 's/a - b/b + a/' calc.py && python3 -m unittest",
        ],
      }),
    cwd: z
      .string()
      .optional()
      .openapi({ description: 'Where each command runs (default the home folder; `~/app` works).' }),
    wait: z.number().int().min(0).max(25).optional().openapi({
      description:
        'Seconds to wait for the commands to finish (default 20, at most 25); one still running answers its card with `status: running`.',
    }),
    name: name.optional().openapi({ description: 'Copies are called `<name>-1` … `<name>-<count>`.' }),
    labels: LabelsSchema.optional().openapi({ description: 'Set over the source machine’s labels.' }),
    ttlMinutes: ttlMinutes.optional().openapi({ description: 'Idle minutes for the copies (default: the source’s).' }),
  })
  .refine((input) => input.count !== undefined || input.commands !== undefined, {
    message: 'Say how many copies: count, or commands (one per copy).',
  })
  .refine((input) => !input.count || !input.commands || input.count === input.commands.length, {
    message: 'count and commands disagree: commands has one per copy, so leave count out.',
  })
  .openapi('ForkInput', { description: 'How many copies, what to call them, and what each runs first.' })

const ForkSlotSchema = z
  .object({
    index: z.number().int(),
    id: z.string().optional().openapi({ description: 'The copy’s machine id, when it started.' }),
    machine: MachineSchema.optional().openapi({ description: 'The copy, running.' }),
    problem: z
      .object({ code: z.string(), status: z.number().int(), detail: z.string().optional() })
      .optional()
      .openapi({ description: 'Why this copy did not start.' }),
    command: z.record(z.string(), z.unknown()).optional().openapi({
      description:
        'Its command from `commands`, as a Command (see POST /api/v1/machines/{id}/commands): `status`, `exitCode`, `output.tail`. Still running: follow `_links.self` with `?wait=25`.',
    }),
  })
  .openapi('ForkSlot', { description: 'One copy: its machine, or why it did not start.' })

const ForkResultSchema = z
  .object({
    source: MachineSchema,
    forks: z.array(ForkSlotSchema),
    created: z.number().int(),
    passed: z
      .array(z.string())
      .optional()
      .openapi({ description: 'With `commands`: the copies whose command exited 0, in order.' }),
    failed: z.number().int(),
    _links: LinksSchema,
  })
  .openapi('ForkResult', { description: 'The copies, one slot each, in order.' })

/** `?labels=team=web,env=dev`: every pair must match. */
export const SELECTOR =
  /^([a-z0-9][a-z0-9._/-]{0,62}=[\x20-\x2b\x2d-\x7e]{0,63})(,[a-z0-9][a-z0-9._/-]{0,62}=[\x20-\x2b\x2d-\x7e]{0,63})*$/

export const id = z
  .string()
  .min(1)
  .max(80)
  .openapi({ description: 'The machine’s id, from list_machines or create_machine, or the name of a running one.' })
const ok = <Schema extends z.ZodTypeAny>(description: string, schema: Schema) => ({
  content: { [HAL_JSON]: { schema } },
  description,
})

export const routes = {
  runtimes: createRoute({
    method: 'get',
    path: '/api/v1/runtimes',
    operationId: 'listRuntimes',
    tags: [TAG],
    summary: 'Runtimes',
    description:
      'What can run machines on this server, the default first, and what each can do: pass one as `runtime` to POST /api/v1/machines.',
    responses: {
      200: ok(
        'The runtimes.',
        z
          .object({
            default: z.enum(RUNTIMES),
            runtimes: z.array(CapabilitiesSchema),
            _links: LinksSchema,
          })
          .openapi('Runtimes', { description: 'Each runtime this server has, and what its machines can do.' }),
      ),
      ...problemResponses(401),
    },
  }),
  list: createRoute({
    method: 'get',
    path: PATH,
    operationId: 'listMachines',
    tags: [TAG],
    summary: 'Machines',
    description:
      'Every machine, the newest first, a page at a time. `status=running` keeps the ones you can use; `labels=task=fix-login` or `name=` finds the ones you made earlier.',
    request: {
      query: z.object({
        status: z
          .enum(['booting', 'running', 'stopped', 'lost'])
          .optional()
          .openapi({ description: 'Only machines in this state; `running` are the ones you can use.' }),
        name: z.string().optional().openapi({ description: 'Only machines with this name.' }),
        forkedFrom: z.string().optional().openapi({
          description: 'Only the copies fork made of this machine: with `status=running`, the ones to clean up.',
        }),
        labels: z
          .string()
          .regex(SELECTOR, 'labels is key=value pairs joined by commas: team=web,env=dev')
          .optional()
          .openapi({ description: 'Only machines with every one of these labels: `team=web,env=dev`.' }),
        limit: limitQuery({ fallback: 50, max: 100 }),
        cursor: cursorQuery,
      }),
    },
    responses: { 200: ok('A page of machines.', MachinePageSchema), ...problemResponses(400, 401) },
  }),
  get: createRoute({
    method: 'get',
    path: `${PATH}/{id}`,
    operationId: 'getMachine',
    tags: [TAG],
    summary: 'One machine',
    description: 'A machine: its status, why it ended if it did, and its guest memory while it runs.',
    request: { params: z.object({ id }) },
    responses: { 200: ok('The machine.', MachineSchema), ...problemResponses(401, 404) },
  }),
  create: createRoute({
    method: 'post',
    path: PATH,
    operationId: 'createMachine',
    tags: [TAG],
    summary: 'Make a machine',
    description:
      'Boots a fresh Linux machine (about a second), or a copy of a snapshot. Answers 201 once it is ready for commands.',
    request: { body: { required: false, content: { 'application/json': { schema: MachineInputSchema } } } },
    responses: {
      200: ok('The running machine that already had this name (`ifExists: "return"`).', MachineSchema),
      201: ok('The machine, running.', MachineSchema),
      ...problemResponses(400, 401, 404, 409, 429, 503),
    },
  }),
  update: createRoute({
    method: 'patch',
    path: `${PATH}/{id}`,
    operationId: 'updateMachine',
    tags: [TAG],
    summary: 'Change a machine',
    description:
      'Renames it, sets or removes labels, or gives it more idle time (`ttlMinutes`, counted from now). Fields left out stay as they are.',
    request: {
      params: z.object({ id }),
      body: { required: true, content: { 'application/json': { schema: MachineChangeSchema } } },
    },
    responses: { 200: ok('The machine, changed.', MachineSchema), ...problemResponses(400, 401, 404, 409, 410) },
  }),
  fork: createRoute({
    method: 'post',
    path: `${PATH}/{id}/fork`,
    operationId: 'forkMachine',
    tags: [TAG],
    summary: 'Copy a machine',
    description:
      'Makes `count` running copies of a machine as it is now: its files, installed tools and running processes, each copy on its own from then on. Use it to try several fixes at once. Processes keep running in each copy, but commands started through the API stay with the source. Each copy succeeds or fails on its own.',
    request: {
      params: z.object({ id }),
      body: { required: true, content: { 'application/json': { schema: ForkInputSchema } } },
    },
    responses: {
      201: ok('The copies, one slot each.', ForkResultSchema),
      ...problemResponses(400, 401, 404, 409, 410, 429, 503),
    },
  }),
  remove: createRoute({
    method: 'delete',
    path: `${PATH}/{id}`,
    operationId: 'deleteMachine',
    tags: [TAG],
    summary: 'Delete a machine',
    description: 'Powers the machine off. Commands still running on it end as `lost`; its files go with it.',
    request: { params: z.object({ id }) },
    responses: { 200: ok('The machine, stopped.', MachineSchema), ...problemResponses(401, 404) },
  }),
}
