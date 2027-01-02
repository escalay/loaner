# How Loaner fits together

One process serves every door (REST, MCP, the SDK, the docs) from one set of routes, and knows machines only through
a small interface. This page walks the layers, the line where the kind of machine stops mattering, one command through
the whole stack, where network rules are enforced, and how a shared port reaches the outside. The rules a change keeps
are in [apps/api/AGENTS.md](../apps/api/AGENTS.md).

## The parts

```mermaid
flowchart LR
  callers["Agents and apps<br/>MCP, REST, SDK"] --> proxy["Caddy or the platform's proxy<br/>https, shared ports"]
  visitors["People opening a shared port"] --> proxy
  proxy --> api["Loaner API<br/>keys, OAuth, policies"]
  api --> engine["Its own Docker engine<br/>container machines, gVisor optional"]
  api --> wasm["Wasm kernels<br/>in worker threads of the API"]
  engine --> egress["Egress gateway<br/>each machine's network rules"]
  updater["Updater<br/>verifies signed releases"] -. restarts .-> api
```

The image holds the API and a Docker engine of its own (`/state/docker`), which is why it runs privileged: machines
are containers of that engine, never of the host's. The updater is a separate container with the host's Docker socket,
so the API itself never holds it ([updates.md](updates.md)).

## Three layers, one way down

| Layer | Folder | What it is |
|---|---|---|
| The standard | `apps/api/src/kit/` | the house API kit: problem+json errors, HAL links, pages, MCP, the event feed, webhooks, keys and OAuth. Shared with other apps and copied in, so it changes only by an upgrade |
| The product | `apps/api/src/features/` | machines, commands, files, ports, snapshots, network rules, access, updates, usage: everything a caller sees |
| The compute | `apps/api/src/drivers/` | what runs a machine. Features see only `drivers/index.ts` (`Driver`, `Guest`, `Capabilities`) and `drivers/policy.ts` (the network policy); only `app.ts` names a driver |

`test/architecture.test.ts` fails on an import that crosses a layer the wrong way: a feature reaching into one
driver's folder, a driver importing a feature or the kit, one driver importing another.

## The seam

Everything above `drivers/index.ts` is the same whatever a machine is made of. A driver boots guests; a guest is a
handful of calls:

| Call | Used by | A container | A wasm kernel |
|---|---|---|---|
| `exec` | files, stats, app installs, port checks | `docker exec` | a process in the guest |
| `spawn` | commands and scripts: streams, stdin, signals | `docker exec`, supervised so a signal reaches the whole group | a process in the guest |
| `fetch`, `connect` | calling or waiting for a server inside | a relay over an exec, so it works on a remote engine too | the guest's own network stack |
| `onOutput`, `exited`, `stop` | the console, ends nobody asked for, power off | logs, wait, remove | the kernel's console, its worker ending |
| `setNetwork` | changing a running machine's rules | the gateway's policy file | the Wisp server's policy |
| `Driver.save` | snapshots and forks | `docker commit`: files | the kernel's memory image |

What each driver can do is on every machine card as `capabilities`, and a call one can't serve is a 409 that says why:

| | `container` (`drivers/docker/`) | `wasm` (`drivers/unkernel/`) |
|---|---|---|
| Speed | native | 10 to 50 times slower than native |
| Fork and snapshot | files (processes start again) | running memory (processes go on) |
| Network | through an HTTP proxy: curl, apt, pip, npm, git | any TCP and UDP, DNS included |
| Disk quota, templates | yes, from any image or Dockerfile | no |
| Survives an API restart | yes, adopted again with its files | no, it runs inside the API |
| Needs | Linux and Docker | any Node |

A third kind of machine is a folder under `drivers/`, passing the shared suite in `drivers/contract.ts` (boot, exec,
spawn and signals, ports, console, snapshots, network rules), and one line in `app.ts`. Firecracker microVMs are the
next one on the [roadmap](roadmap.md).

## One command through the stack

```mermaid
sequenceDiagram
  autonumber
  participant A as Agent
  participant M as /mcp (kit)
  participant C as commands feature
  participant R as runner
  participant G as Guest (driver)
  A->>M: tools/call run_command
  M->>C: POST /api/v1/machines/{id}/commands
  C->>R: start the command
  R->>G: spawn sh -c, its own process group
  G-->>R: output, read into the log the whole time
  C-->>M: 202 and Location when it runs past its wait
  M-->>A: "still running: call get_command"
  A->>M: get_command, wait 25
  G-->>R: the process exits
  R-->>A: exit code, output, errorLines
```

Only the spawn depends on the driver. The 202, the log read by byte offset (JSON, live SSE, or a `Range` request),
the `command.ended` event and its webhook are the same for every machine.

## Where network rules are enforced

A machine's rules (`open`, `allowlist`, `off`) are one policy, decided by `drivers/policy.ts` for every driver. Only the
place a connection is stopped differs:

- **Containers** have no network device of their own. Their proxy settings point at the egress gateway, a container on
  Loaner's engine that applies each machine's policy per request through a socket of its own.
- **Wasm kernels** send every TCP and UDP flow through a Wisp server inside the API, which applies the policy.

Either way a refusal comes back to the caller: on the command (`networkDenials`, with the change that would allow it),
on `GET …/network`, and as a `network.denied` event.

## A shared port

```mermaid
sequenceDiagram
  participant V as Visitor
  participant P as Caddy
  participant L as Loaner
  participant G as machine, port 8000
  V->>P: https://k3j…a9.loaner.example.com/
  P->>L: GET /api/ports/tls-ask?domain=k3j…a9.loaner.example.com
  L-->>P: 200, a port is shared at that host
  P->>P: certificate for that host, once
  P->>L: the request, its host kept
  L->>G: the request, streamed both ways
  G-->>V: the answer
```

The URL is the secret: a share's host is 24 random letters and digits, answered before the API asks for a key, and it
ends when the port is unshared or the machine ends. Shares live on hosts of their own (`<slug>.<PUBLIC_HOST>`,
`<slug>.<PORTS_DOMAIN>`, or a `PORTS_HOST` template), never under a path of the API's, so code running in a machine
can't reach the API's cookies or sign-in pages.

## Where state lives

Everything worth keeping is in the `/state` volume: the SQLite database (machines, commands, keys, events), command
logs, snapshots, templates, artifacts' files, the database of each artifact and app (a SQLite file of its own in
`/state/data`), and the engine with its images and containers. Container machines outlive a restart or an
update and are adopted again; their running commands are marked lost. Wasm machines end with the process.

## How it started

Loaner began as a demo, now `apps/desktop`: [unkernel](https://github.com/pithings/unkernel)'s Linux desktop in a
browser tab, with [agentak](https://github.com/pithings/agentak)'s chat docked on the left and an agent typing into a
terminal tab you can watch. The machine behind it got a shape of its own (`packages/machine`: run, read, write, list,
events), then an API so agents anywhere could use one, then the driver seam so a machine could be a container as well
as a wasm kernel. The desktop still runs that first version.
