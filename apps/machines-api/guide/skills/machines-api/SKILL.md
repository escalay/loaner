---
name: machines-api
description: "Use when a task needs a Linux machine to run commands, install packages, build or test code, run a server, or try something without touching the user's own computer: Machines API makes one in half a second (create_machine, run_command, get_command, read_output, write_file, fetch_port, save_snapshot)."
---

# Machines API

You use Machines API to get Linux machines of your own: real kernels with their own files, processes and internet,
where you are "user" with passwordless sudo. Use its MCP tools when you are connected to it; otherwise call its API
at the deployment's address. Everything it offers is listed in `/llms.txt`.

## Pick the playbook

| The user wants to… | Playbook |
|---|---|
| know what this service can do | [find-your-way](references/find-your-way.md) |
| run something that takes minutes (an install, a build, a test suite) and know how it ended | [follow-a-long-command](references/follow-a-long-command.md) |
| run a web server or API in the machine and check it answers | [run-a-server](references/run-a-server.md) |
| stop installing the same tools on every new machine | [save-a-base-machine](references/save-a-base-machine.md) |

## Rules

- A `202` or "still running" is not an error: the command goes on in the background. Follow it with get_command
  (wait 25) until its status is not running. Never run it again to "check" on it.
- Read `state` and `exitCode` before you say something worked: `done` only means it ended.
- Write files with write_file, not echo or heredocs; pass `-y` and similar flags so nothing waits for an answer.
- Follow the `_links` in an answer instead of building addresses yourself. On an error, read `detail`: it says what
  to change.
- Delete machines you are done with; a forgotten one stops after it has been idle for `ttlMinutes`.
