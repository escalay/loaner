# Sandbox products: what to copy for Loaner

Written on 2026-11-29; Loaner's column was brought up to date on 2026-11-30. The other products' columns are as they
were checked then.

Researched 2026-11-29 from official docs, OpenAPI specs and SDK source. Our side was checked against
`apps/api/src/features/*` and `guide/llms.txt`. Claims marked "verified" were re-fetched by hand. The rest
come from research passes over the cited pages and were not each re-read. Anything nobody could confirm is marked
unverified.

Two products are not live benchmarks any more. Runloop is "winding down its services" (support ended 2026-11-13,
[verified](https://docs.runloop.ai/docs/transitions/overview.md)), and `@codesandbox/sdk` is now called the
"legacy SDK" ([Together docs](https://docs.together.ai/docs/together-code-sandbox-legacy.md)). Both are still worth
reading for their design.

## What to copy

### Must-have

1. **Labels on machines, and filtering by them.** E2B lists by `metadata`
   ([list](https://docs.e2b.dev/sandbox/list.md)). Fly filters with `?metadata.key=value`
   ([OpenAPI](https://docs.fly.io/api/machines/openapi.json)). Vercel filters by `tags`
   ([MCP tools](https://vercel.com/docs/agent-resources/vercel-mcp/tools/sandboxes), verified). Daytona allows up to
   100 labels ([sandboxes](https://www.daytona.com/docs/linux-sandboxes.md)). Today our `name` is free text, and
   `GET /machines` filters only by `status`. Labels give an agent (or a tool running several agents) a way to find
   "my machines" again after it loses context.
   *Effort: ~half a day. Touches:* `POST /machines`, `GET /machines`, `create_machine`, `list_machines`, the machines
   schema.

2. **Fork into N machines in one call, with a result for each.** E2B's `fork({count})` makes up to 20, and "each
   fork succeeds or fails independently": the list holds a sandbox or an error per slot
   ([fork](https://docs.e2b.dev/sandbox/fork.md), verified). Morph does the same with `branch?count=N`
   ([OpenAPI](https://cloud.morph.so/api/openapi.json)). We already have the parts (save a snapshot, then clone from
   it in ~270 ms) but they take two calls and N creates. A single `fork` is the step an agent reaches for when it
   wants to "try three fixes in parallel".
   *Effort: 1 day. Touches:* a new `POST /machines/{id}/fork {count}`, `fork_machine`, the 429 limit (count the
   whole batch first).

3. **Edit and search tools for files.** Models are trained on Anthropic's `str_replace_based_edit_tool`
   (`view` with line numbers, `str_replace`, `insert`). Its errors read "Error: Found 3 matches for replacement text.
   Please provide more context to make a unique match." and "Error: No match found for replacement. Please check your
   text and try again." ([text editor tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/text-editor-tool.md),
   verified). Daytona has `fs.glob`, `grep`, `replace` and `writeMany`
   ([files](https://www.daytona.com/docs/file-system-operations.md)). Vercel and CodeSandbox both write many files in
   one request (a tarball or a zip). Our `write_file` replaces the whole file, so every small edit costs a full
   rewrite, which is a common source of agent mistakes.
   *Effort: 1–2 days. Touches:* `PUT /machines/{id}/files` (add a `PATCH` edit with old/new strings), a new
   `GET …/files/search`, an optional tarball body on `PUT`, and the `edit_file` and `search_files` tools.

4. **Keep-alive, a warning before expiry, and a stop reason.** Vercel sends `sandbox.session.expiring` one minute
   before the timeout, takes `extendTimeout()`, and reports a `stopReason` of `requested`, `snapshot`, `timeout`,
   `exited` or `error` ([lifecycle webhooks](https://vercel.com/docs/sandbox/lifecycle-webhooks), verified). Daytona
   has `resetIdleTimer` ([sandboxes](https://www.daytona.com/docs/linux-sandboxes.md)) and E2B has `setTimeout()`
   ([sandbox](https://docs.e2b.dev/sandbox.md)). We set `ttlMinutes` only at create time, and the reaper is
   invisible to the agent. Put `expiresAt` on the machine record, add a way to extend it, and use a fixed enum for
   `endReason`.
   *Effort: ~half a day. Touches:* `PATCH /machines/{id} {ttlMinutes}`, `GET /machines/{id}`, the reaper, the
   `extend_machine` tool.

5. **Egress policy, with a denial the agent can read.** microsandbox answers a blocked request with JSON 403
   `{code: "network_policy_denied", message, domain}` and lets the operator set the text, for example "Ask the user
   for network access." ([networking](https://docs.microsandbox.dev/networking/overview.md), verified). E2B, Daytona,
   Modal, Vercel and Sprites all accept domain or CIDR allowlists, and most can change them while the machine runs
   (links in the table). Our machines use `net: { kind: 'direct' }`, the host's network
   (`src/features/machines/kernel.ts:83`). This matters as soon as the API is reachable beyond a private network.
   *Effort: unverified. It depends on whether unkernel's net backend can filter. A few days if it can hook DNS or
   connect. Touches:* `POST /machines {network}`, `PATCH /machines/{id}`, kernel setup.

### Nice-to-have

6. **Wait for a port to open.** CodeSandbox has `ports.waitForPort` ([source](https://github.com/codesandbox/codesandbox-sdk/blob/main/src/SandboxClient/ports.ts)),
   Sprites streams `port_opened` events ([exec WebSocket](https://docs.fly.io/sprites/api/websockets/execute-command.md)),
   and Modal has readiness probes with `wait_until_ready()` ([sandboxes](https://modal.com/docs/guide/sandboxes.md)).
   Today an agent starts a server and then polls `fetch_port` until it stops failing.
   *Effort: ~half a day. Touches:* `GET /machines/{id}/ports/{port}?wait=25`, `wait_for_port`.

7. **A lifecycle event feed, then webhooks.** E2B keeps `sandbox.lifecycle.*` events with a `kill_reason` for 7 days
   and signs its webhooks ([events](https://docs.e2b.dev/sandbox/lifecycle-events-webhooks.md)). Fly offers
   `GET /wait?state=…&from_event_id` ([OpenAPI](https://docs.fly.io/api/machines/openapi.json)). Vercel delivers the
   same events to agents as MCP events ([webhooks](https://vercel.com/docs/sandbox/lifecycle-webhooks), verified).
   *Effort: 1–2 days. Touches:* a new `GET /events?wait=`, a later webhook switch (the kit already has a `webhooks`
   flag pattern).

8. **Get or create by name.** Vercel's `Sandbox.getOrCreate({name, onCreate, onResume})`
   ([SDK reference](https://vercel.com/docs/sandbox/sdk-reference)) lets an agent restart and still find its
   workspace without keeping an id. We have `Idempotency-Key`, which covers retries but not "the machine I called
   `api-tests`".
   *Effort: hours. Touches:* `POST /machines` (unique `name` and `ifExists: return`).

9. **Separate stdout and stderr in the record.** Daytona tags each log frame with a `channel`
   ([log streaming](https://www.daytona.com/docs/log-streaming.md)). Anthropic's and OpenAI's tool results both have
   separate `stdout` and `stderr` ([code execution](https://platform.claude.com/docs/en/agents-and-tools/tool-use/code-execution-tool.md),
   [shell tool](https://developers.openai.com/api/docs/guides/tools-shell.md)). Our `output.tail` is "stdout and
   stderr together, in order" (`src/features/commands/routes.ts:49`). Keep the merged log, and add a short
   `stderrTail` so the error text is easy to find.
   *Effort: ~half a day. Touches:* the commands runner, `CommandSchema`.

10. **Scoped tokens once auth lands.** The Sprites MCP default token can create only Sprites named `mcp-*`, up to
    a cap, and each tool is marked read-only or destructive
    ([remote MCP](https://docs.fly.io/sprites/integrations/remote-mcp.md)). Morph mints per-devbox agent tokens with
    scopes and a `purpose` ([agent tokens](https://cloud.morph.so/docs/devboxes/agent-tokens)).
    *Effort: days, as part of the auth work. Touches:* the kit auth and every route.

Considered and left off the list: a stateful Jupyter-style interpreter (E2B `runCode` contexts,
[docs](https://docs.e2b.dev/code-interpreting/contexts.md)). It is popular, but it suits data work more than our
shell-first loop, and slow wasm compute makes it less attractive. Desktop and computer use (E2B, Daytona) for the
same reason.

## Comparison

| Capability | Loaner (us) | E2B | Daytona v2 | Modal | Vercel | Cloudflare 1.0 | Fly Machines | Sprites | Morph |
|---|---|---|---|---|---|---|---|---|---|
| Long command | wait ≤25 s, then 202 and a long-poll | `background`, `connect(pid)` | `waitMs` ≤600 s, then poll | iterate stdout, no reattach (unverified) | `detached`, `getCommand` | build your own (pid files) | sync exec ≤600 s | exec survives disconnect, reattach by session | sync, or tmux on devboxes |
| Streaming output | cursor, SSE with Last-Event-ID, Range | callbacks, starter client only | SSE with cursor and Last-Event-ID | async iterator, kept 10 min | `logs()` generator | ReadableStream | none | WebSocket | SSE |
| PTY and stdin | `interactive` and `send_input` | `pty.*`, reattach | `pty`, replay | `pty` flag | `openInteractive` WebSocket | `exec({pty})` | none | TTY, detach | tmux send-keys |
| Bulk files, search, watch | batch write, grep and glob search, tar in and out; no watch | multi-write, no search, `watchDir` | `writeMany`, glob and grep, watch | copy, no search, watch | tarball, no search, no watch | none (patterns) | none | `/fs/*`, watch | SFTP only |
| Labels and filters | `name`, labels, `status`, `forkedFrom` | metadata | labels | tags | tags (5) | labels (10) | metadata filter | labels, prefix | metadata filter |
| Pause, snapshot, fork | snapshot, fork×10 with a command each, templates from any image | pause, snapshot, fork×20 | pause, snapshot, fork | FS and memory snapshots (exp.) | auto-persist, fork | FS snapshot (beta) | suspend | checkpoints | pause, branch×N |
| Keep-alive | TTL at create, extend, `disk_low` event | `setTimeout` | `resetIdleTimer` | `idle_timeout` | `extendTimeout`, expiring hook | inactivity timer | `auto_destroy` | in-VM task TTL | TTL plus `ttl_action` |
| Ports | `POST …/ports/{p}/fetch`, public share URL | `3000-<id>.e2b.app` | signed per-port URL | connect tokens | `domain(port)` | your Worker | `*.fly.dev` | `<name>.sprites.app` | `/http` expose |
| Egress | allow and deny, live, refusals recorded | allow and deny, live | policy, live | CIDR and SNI | rules plus header injection | off by default, intercept | network policies | DNS allowlist | none found |
| MCP | full mirror, poller hint | archived; docs MCP | v0 only | none found | generated sandbox tools | 7 tools | flyctl wrapper | hosted, scoped | none found |
| Agent docs | llms.txt, skill, `.well-known` | llms.txt, docs MCP | llms.txt, AGENTS.md, SKILL.md, `.well-known` | llms.txt, skills | `.md` pages, skills | `.md`, search endpoint | llms.txt | llms.txt via fly.io | llms.txt index |
| Errors | problem+json with `/problems/{code}` | typed, says the next step | `{code, retry_after_seconds, limit}` | exception classes | `APIError` | `{code, operation, path}` | `{error, status}` | `{type:error, code}` | `{detail, error_code}` |
| Events | feed with long-poll, signed webhooks | events API, webhooks | Svix webhooks | dashboard only | webhooks, MCP events | none | events list, `/wait` | none found | none found |
| Metrics | stats with top processes, console | `getMetrics` every 5 s | metrics, OTel | none found | charts | Workers logs | Prometheus | usage | `/metrics` |

Sources are in the product sections below.

## Products

**E2B.**
- Background commands time out after 60 s unless `timeoutMs: 0`, and streamed output reaches only the client that
  started the command, so the docs say to redirect it to a file ([background](https://docs.e2b.dev/commands/background.md)).
- Error messages name the fix, for example "…modify the sandbox timeout by passing 'timeoutMs'"
  ([errors.ts](https://github.com/e2b-dev/E2B/blob/main/packages/js-sdk/src/errors.ts)).
- Idempotent create returns named 409 and 422 codes ([idempotency](https://docs.e2b.dev/sandbox/idempotency.md)).
- The sandbox MCP server was archived on 2026-04-16 ([repo](https://github.com/e2b-dev/mcp-server), verified). What
  remains is a docs MCP at `docs.e2b.dev/mcp` ([quickstart](https://docs.e2b.dev/quickstart.md)).
- Templates are snapshots of a VM that is already running, so a sandbox starts in ~80 ms with its processes up
  ([how it works](https://docs.e2b.dev/template/how-it-works.md)).

**Daytona.**
- It has two platforms: v2 at daytona.com and the older v0 at daytona.io ([upgrade](https://www.daytona.io/docs/en/upgrade-to-v2.md)).
- v2 has a single `processes` resource with `kind` set to exec, pty, code or session, plus `waitMs`. Tags group
  processes so you can list or stop them together ([process execution](https://www.daytona.com/docs/process-execution.md), verified).
- You choose a log retention policy per process, and output that has expired returns `409 CURSOR_EXPIRED`
  ([log streaming](https://www.daytona.com/docs/log-streaming.md)).
- MCP exists only for v0 ([MCP](https://www.daytona.io/docs/en/mcp.md)). Agent docs include `/AGENTS.md`,
  `/SKILL.md` and `.well-known` files ([AGENTS.md](https://www.daytona.com/AGENTS.md)).

**Modal.**
- Exit snapshots save the filesystem on every exit, including OOM and idle timeout
  ([exit snapshots](https://modal.com/docs/guide/sandbox-exit-snapshots.md)).
- Connect tokens add an `X-Verified-User-Data` header the sandbox can trust ([networking](https://modal.com/docs/guide/sandbox-networking.md)).
- `ContainerProcess` has no kill and no reattach by id (unverified, [reference](https://modal.com/docs/sdk/py/latest/container_process.md)).

**Vercel Sandbox.**
- Sandboxes persist by default: the filesystem is snapshotted on stop and resumes on the next call
  ([persistent](https://vercel.com/docs/sandbox/concepts/persistent-sandboxes)).
- Firewall rules can inject headers, so a secret never enters the VM ([firewall](https://vercel.com/docs/sandbox/concepts/firewall)).
- The Vercel MCP has sandbox tools generated from REST (`run_session_command`, `get_session_command` with `wait`,
  `extend_session_timeout`). It also lists three versions of `create_sandboxes_v2/v3/v4`, a warning against
  generating tools mechanically ([tools](https://vercel.com/docs/agent-resources/vercel-mcp/tools/sandboxes), verified).

**Cloudflare Sandbox SDK 1.0 and Containers.**
- 1.0 removed sessions. `startProcess`, `streamProcessLogs`, `runCode` and `exposePort` became patterns you write
  yourself ([API map](https://developers.cloudflare.com/sandbox/sdk/migrate/api-map/), verified).
- Internet is off by default ([API map](https://developers.cloudflare.com/sandbox/sdk/migrate/api-map/)).
- File errors look like Linux errors: `{code:'ENOENT', operation, path}` ([files](https://developers.cloudflare.com/sandbox/reference/files/)).
- The MCP server has 7 flat tools (`container_exec` and others) ([repo](https://github.com/cloudflare/mcp-server-cloudflare/tree/main/apps/sandbox-container)).

**Fly Machines.**
- `GET /wait?state=` blocks until the state is reached. Leases lock with a nonce. Errors carry a stable `status`
  code next to free text ([OpenAPI](https://docs.fly.io/api/machines/openapi.json)).
- Exec is synchronous only, at most 600 s (same spec).
- The hosted MCP's tool list is unverified ([setup](https://docs.fly.io/model-context-protocol/setup-agent.md)).

**Fly Sprites.**
- A Sprite goes warm after ~30 s idle (memory frozen, resumes in 100–500 ms), then cold
  ([lifecycle](https://docs.fly.io/sprites/concepts/lifecycle.md)).
- Exec sessions survive a disconnect and can be reattached; slow operations stream NDJSON progress
  ([working with Sprites](https://docs.fly.io/sprites/working-with-sprites.md)).
- `sprites.dev/llms.txt` returns 404; the docs are listed in [fly.io's llms.txt](https://fly.io/docs/llms.txt).

**Morph Cloud.**
- `branch?count=N`, `ttl_action: stop|pause`, and wake on HTTP or SSH ([TTL](https://cloud.morph.so/docs/documentation/instances/ttl),
  [wake-on](https://cloud.morph.so/docs/documentation/instances/wake-on)).
- Build steps are hashed in a chain, so a recipe re-runs only from the first step that changed
  ([build caching](https://cloud.morph.so/docs/examples/snapshot-build-caching)).
- No MCP found. The Computer API was removed ([SDK](https://github.com/morph-labs/morph-python-sdk/blob/main/morphcloud/api.py)).

**Runloop (design reference only).**
- `execute` with `optimistic_timeout` ≤25 s returns a still-running status rather than failing, which is our 202
  pattern ([OpenAPI](https://docs.runloop.ai/openapi-specs/stainless-processed-openapi.json)).
- Named shells keep cwd and env between commands ([named shells](https://docs.runloop.ai/docs/devboxes/named-shells.md)).
- Its llms.txt has a "Gotchas" section written to the model ([llms.txt](https://docs.runloop.ai/llms.txt)).

**CodeSandbox / Together.**
- codesandbox.io/docs returned 403, so these facts come from source.
- Templates hibernate with the dev server already running, and `bootupType` says whether setup ran again
  ([legacy docs](https://docs.together.ai/docs/together-code-sandbox-legacy.md)).

**Open source.**
- microsandbox's MCP has about 35 tools, including `sandbox_exec_start` and `sandbox_exec_poll`, and log reads with
  grep and cursors ([repo](https://github.com/superradcompany/microsandbox-mcp)).
- Kubernetes agent-sandbox adds warm pools and claims ([repo](https://github.com/kubernetes-sigs/agent-sandbox)).
- Arrakis has been stale since 2025-06 ([repo](https://github.com/abshkbh/arrakis)).
- Docker's Sandboxes API returns 202 for slow work and keeps `Idempotency-Key` for at least 24 h
  ([errors](https://docs.docker.com/ai/sandboxes-api/errors/)).

**OpenAI and Anthropic.**
- What the models expect from a command result: separate stdout and stderr, an exit code or timeout outcome, and
  `max_output_length` truncation ([OpenAI shell](https://developers.openai.com/api/docs/guides/tools-shell.md)).
- Anthropic's error codes include `execution_time_exceeded` and `file_not_found`
  ([code execution](https://platform.claude.com/docs/en/agents-and-tools/tool-use/code-execution-tool.md)).
- Both labs now accept third-party sandboxes. OpenAI uses `codex exec-server`
  ([self-hosted](https://developers.openai.com/api/docs/guides/agents-api/environments/self-hosted.md)); Anthropic
  uses `self_hosted` environments ([Managed Agents](https://platform.claude.com/docs/en/managed-agents/self-hosted-sandboxes.md)).
  Daytona, E2B, Modal and others publish provider guides there. That is a distribution channel, not a feature.

## Where we're already ahead

- **The MCP surface for long work.** Ours mirrors the routes in full, and a still-working reply names the tool to
  poll next. E2B archived its MCP, Daytona's covers only v0 and runs commands synchronously, and Cloudflare's 7
  tools are synchronous (links above). Sprites and microsandbox come close (`sandbox_exec_poll`). Vercel's is
  broader, but its tools are generated and include duplicates.
- **Reading output.** A single byte-offset log is readable by cursor, by SSE with `Last-Event-ID`, and by HTTP
  Range, from any client and after any disconnect. That beats E2B (starter client only), Modal (gone after 10
  minutes) and Cloudflare (tied to the request). **Daytona v2 is level with us** (cursor SSE with `Last-Event-ID`),
  and Runloop had offset SSE.
- **Wait-then-202.** This is level with Daytona (`waitMs`) and Runloop (`optimistic_timeout` ≤25 s), not ahead.
  The 201/202 status split and `Location` header are cleaner HTTP than either.
- **Errors.** problem+json with a `/problems/{code}` page per error goes further than Fly's `status` or Daytona's
  `code`. E2B's typed errors are better at naming the next step in the message itself.
- **Discovery.** Our `/.well-known/api-catalog`, skills index and MCP server card match Daytona's, and nobody else
  has as much.
- **Watching a machine.** `stats` with the busiest processes and the kernel `console` go further than E2B, Morph or
  Daytona, which report CPU, memory and disk only.
- **Install recipes.** Nineteen one-call app installs. The closest thing is Docker's "kits".

Where we are behind for reasons outside the API: no auth, a single server process, and compute several times slower
than a native VM (llms.txt says so).

## Open questions and things not verified

- Whether unkernel's `direct` net backend can enforce an egress policy. This decides the effort for item 5.
- The brief and the repo disagree in three places, and this document follows the repo:
  - ports are `POST …/ports/{port}/fetch`, not an `ANY` proxy;
  - the default `wait` is 20 (max 25);
  - commands are filtered with `state=running`, not `status=running`.
- Unverified: the tool list of Fly's hosted MCP, kill and reattach for Modal processes, the Modal tunnel domain
  (`w.modal.host` against an example `r5.modal.host`), whether a Morph exec timeout kills the remote process, and
  whether Runloop's list endpoint can filter by metadata.
- codesandbox.io/docs returned 403, and its facts come from SDK source.

## Measured here (2026-11-29)

- **Egress through Wisp.** unkernel's worker mode takes only the `direct` and `wisp` network backends, with no
  filter hook. Routing every flow through a Wisp server inside the API costs nothing measurable: `apt-get install -y
  python3 curl` took 35.9 s and 36.9 s over wisp against 35.7 s and 37.7 s direct. UDP DNS to 1.1.1.1 works; a
  snapshot restores under a new wisp path, and a `direct` snapshot restores under wisp; a networked snapshot can't
  restore without a network device ("the snapshot has a network device, which this machine is not given").
- **A separate stderr.** Reading stdout and stderr as two streams put `echo a; echo b >&2; echo c` out of order in
  269 of 300 runs, and a `tee` inside the guest reordered the merged log too. The API keeps one merged log in write
  order and points at the error lines of a failed command instead.

