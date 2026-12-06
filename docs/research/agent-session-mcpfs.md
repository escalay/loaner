# One agent session on Loaner: what got in the way

Written on 2026-12-06 from a real task (fixed in 0.9.0, see the end): an agent (Claude Code, through Yardhand) used Loaner to build OpenAI's
[mcpfs](https://github.com/openai/mcpfs) (Rust, Linux FUSE) and mount Yardhand with it. The task worked: the
mount came up, tools ran as shell commands. It took about 40 minutes, of which roughly 15 went to the problems
below. Each finding names its evidence; the fix column is a proposal, not a decision.

Machines used: two containers (x86_64, 4 CPU) and five wasm machines (aarch64, 512–2048 MiB, 1–2 CPU) on the
production instance, 0.8.x.

## Must fix

### 1. Using a machine never counts as activity: the idle timer is a lifetime timer

**What happened.** A wasm machine made with `ttlMinutes: 15` stopped as `idle for 15 minutes` while a command was
running on it, after six commands and a file write. Every machine from the session shows `lastActiveAt` equal to
`createdAt`, and each one stopped exactly `ttlMinutes` after it was made:

| Machine | createdAt | lastActiveAt | endedAt | ttl |
| --- | --- | --- | --- | --- |
| `mch_0mxanmq3arn3z49a6q4` (wasm) | 16:56:20 | 16:56:20 | 17:11:23 | 15 |
| `mch_0mxanm80yjfpjetfsk5` (container) | 16:55:56 | 16:55:56 | 18:26:09 | 90 |
| `mch_0mxaocqz32j2793jwtd` (wasm) | 17:16:34 | 17:16:34 | 18:46:38 | 90 |

**Why.** `guestOf` marks every use with `void touch(id)` (`features/machines/pool.ts:628`). `touch` returns
`repo.update(...)`, a Drizzle query builder (`features/machines/repo.ts:54`), and Drizzle builders run only when
awaited. `void` drops it, so the update is never sent. Checked locally against `drizzle-orm/sqlite-proxy`, the
driver the kit uses: `void touch()` sends 0 queries, `await touch()` sends 1. The two awaited callers
(`ifExists: "return"` and adopting after a restart) do work.

**Effect.** Every machine dies at `createdAt + ttlMinutes`, however busy. A long build or a running server is cut
off, and `machine.expiring` warnings fire on schedule, not on idleness. Deployment machines are spared only because
the supervisor awaits its own `pool.touch`.

**Fix.** Send the update for real (`void touch(id).then(...)`, or `.run()`/`.execute()`), throttled to once per
~30 s per machine so a busy agent doesn't write on every call. Consider also treating a machine with a running
command or a shared port as not idle. Add the missing test: use a machine, check its expiry moved.
*Effort: ~1 hour with the test. Touches:* `pool.ts` (`guestOf`, `touch`, `reap`), `machines.test.ts`.

### 2. FUSE directory listing fails on wasm machines with 2+ CPUs

**What happened.** On a 2048 MiB / 2 CPU wasm machine every `ls` on a FUSE mount failed with `ENOMEM`; the
console showed a warning in `vm_map_ram` from `fuse_readdir`. Lookups and reads of known paths worked.

**Isolated by probe** (bindfs over 300 files, 2026-12-06):

| Memory | CPUs | readdir |
| --- | --- | --- |
| 512 MiB | 1 | works (earlier mcpfs mount) |
| 512 MiB | 2 | `ENOMEM` |
| 2048 MiB | 1 | works, 300 entries |
| 2048 MiB | 2 | `ENOMEM` |

So the trigger is the SMP kernel, not memory.

**Upstream.** Known and fixed: [unkernel#93](https://github.com/pithings/unkernel/issues/93), fixed by
[#127](https://github.com/pithings/unkernel/pull/127) ("limit FUSE readdir replies to one page with a flat
vmalloc"), merged 2026-12-02 and included in `unkernel@0.3.0-261202-b033dc7`. Loaner pins `0.3.0-261129-61519ce`.

**Fix.** Bump unkernel to `0.3.0-261202-b033dc7` or later. The pnpm patch `patches/unkernel@<ver>.patch` has to
be redone or dropped on the bump. Add a regression check: a 2-CPU wasm machine lists a FUSE mount. While there,
the wasm Debian image has no `/etc/mtab` (`fusermount` warns on every mount); a symlink to `/proc/self/mounts`
silences it.
*Effort: ~1–2 hours with the patch rework. Touches:* `package.json`, `patches/`, the unkernel driver tests.
Related, still open upstream: [unkernel#183](https://github.com/pithings/unkernel/issues/183) (erofs `-ENOMEM`
from the same vmap path).

## Should fix

### 3. No way for an MCP agent to move files between machines

**What happened.** The binaries were built on an x86 container and needed on an aarch64 wasm machine. `read_file`
stops at 1 MB, and the REST archive routes (`GET`/`PUT /machines/{id}/archive`, up to 50 MB) have no MCP tool. The
only way over was a public `share_port` URL, opened and closed four times.

**Fix.** A `copy_files` tool (and `POST /machines/{to}/copy`): `{from, path, to, dest}`, done server-side with the
existing archive code, so nothing goes public and the bytes never pass through the agent.
*Effort: ~half a day. Touches:* `features/files` (route, handler, tool), the guide.

### 4. Runtimes don't say what they can do

**What happened.** The agent found out by trial that containers have no `/dev/fuse` (the device cgroup refuses it,
no `CAP_SYS_ADMIN`), that wasm machines run their own kernel with FUSE, and that wasm is aarch64 while containers
are x86_64 (so x86 builds don't run there). `create_machine` also offers `runtime: "vm"`, which this server doesn't
have.

**Fix.** `list_runtimes` and the runtime card gain `arch`, `kernel` (own or shared) and `fuse`. The
`create_machine` enum lists only the server's runtimes, or says which ones it has.
*Effort: ~2 hours. Touches:* `drivers/*/driver.ts` capabilities, `features/machines/tools.ts`, `routes.ts`.

### 5. A key's machine limit counts machines it can't delete

**What happened.** The `gateway` key's policy allows 3 machines. One slot was a `sandstone` deployment's machine,
so only two were usable, and the 403 didn't say a deployment held the third.

**Options.** (a) Leave deployment machines out of `maxMachines`. (b) Keep counting them but name them in the 403
(`2 of yours + deployment sandstone`). (c) A separate `maxDeployments`.
*Touches:* `features/access/access.ts:123`.

### 6. `run_command` over MCP can't set environment variables

The REST command routes accept `env` (`features/commands/routes.ts:90`); the MCP `run_command` and `run_script`
tools don't. The session had to write a secret to a file and `cat` it into the environment. Exposing `env` on the
tools is small. A follow-up worth weighing: named secrets stored on the server and referenced by name, so a key
never has to pass through the agent at all.
*Effort for `env`: ~1 hour. Touches:* `features/commands/tools.ts`.

## Nice to have

7. **Setup repeats.** Every wasm machine spent 104–112 s on `apt-get install fuse3 libssl3t64`, four times.
   Templates and `save_snapshot` already solve this, but nothing nudges toward them. A line in the guide ("set-up
   over a minute: save_snapshot, start copies from it") or a hint on the command result when an install runs
   long would help.
8. **Following long commands costs many calls.** `wait` is capped at 25 s, so a 3-minute build took 8
   `get_command` calls. A higher REST cap, or pointing long waits at `wait_for_events`, would cut that.
9. **FUSE on containers: decided against (2026-12-06).** An opt-in `devices: ["fuse"]` would need `/dev/fuse` and
   `CAP_SYS_ADMIN`, which widens what a container can do to its host. With finding 2 fixed, wasm machines mount
   FUSE on any CPU count, and `copy_files` moves a container's build to them, so containers stay as they are.
10. **A playbook for "build here, run there"**: cross-architecture builds and moving the result, once
    `copy_files` exists.

## What went well

- Machines in about a second, five made and thrown away without thinking about it.
- The two runtimes complement each other: the container built Rust natively (2 min 53 s cold, 1 min after a
  one-line patch), the wasm kernel ran FUSE unprivileged.
- Errors that explain themselves: the machine-limit 403 named the fix, a lost command named why.
- Through Yardhand's REST `/api/calls`, a secret went from the user's shell to a machine without entering the
  agent's transcript.

## Agent-side lessons (not Loaner's to fix)

- Short TTLs plus finding 1 kill machines mid-task; use the default until it's fixed.
- Test the command before backgrounding it: a missing `/usr/bin/time` cost a two-minute wait.
- `fork_machine` would have run the 1-CPU vs 2-CPU comparison in parallel.

## What 0.9.0 changed

| Finding | Change |
| --- | --- |
| 1 | Every use records activity (throttled to once per 30 s); a running command keeps its machine; reading a machine's status doesn't count |
| 2 | unkernel `0.3.0-261202-b033dc7` (the readdir fix), snapshot-detach patch carried over, `/etc/mtab` on fresh machines |
| 3, 10 | `copy_files` (`POST /machines/{id}/copy`, `files.copyFrom`), the build-here-run-there playbook |
| 4 | Capabilities carry `arch`, `kernel` and `fuse`; list_runtimes leads with them |
| 5 | A deployment's machine leaves its key's `maxMachines` count |
| 6 | `env` on run_command and run_script |
| 7, 8 | A save_snapshot hint after installs over a minute; follow-a-long-command explains the 25 s wait and MCP tasks |
| 9 | Decided against (above) |
