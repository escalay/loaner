---
name: loaner
description: "Use when a task needs a Linux machine to run commands or scripts, install packages, build, test or edit code, run a server, try several fixes at once, or work without touching the user's own computer: Loaner makes one in about a second (create_machine, run_command, run_script, get_command, edit_file, fork_machine, fetch_port, save_snapshot). Also when the user wants a repository, folder or web app deployed, hosted or put online at a URL (deploy_app, `npx loaner-sdk deploy`), or a URL kept behind a password (lock_url)."
---

# Loaner

You use Loaner to get Linux machines of your own (containers, or kernels in wasm) with their own files,
processes and internet, where you are "user" with passwordless sudo. Use its MCP tools when you are connected to it; otherwise call its API
at the deployment's address. Everything it offers is listed in `/llms.txt`.

## Pick the playbook

| The user wants to… | Playbook |
|---|---|
| know what this service can do | [find-your-way](references/find-your-way.md) |
| run something that takes minutes (an install, a build, a test suite) and know how it ended | [follow-a-long-command](references/follow-a-long-command.md) |
| run a web server or API in the machine and check it answers | [run-a-server](references/run-a-server.md) |
| deploy a repository, a folder or a web app at a URL that stays (Next.js, Astro, Vite, Node, a static site) | [deploy-an-app](references/deploy-an-app.md) |
| stop installing the same tools on every new machine | [save-a-base-machine](references/save-a-base-machine.md) |
| try several fixes or approaches at once and keep the one that works | [try-in-parallel](references/try-in-parallel.md) |
| build on one machine and run or mount the result on another (cross-arch, FUSE) | [build-here-run-there](references/build-here-run-there.md) |
| change code on a machine: find it, edit it, check it | [edit-code](references/edit-code.md) |
| do many steps or a bulk job (every file, every package) in one go | [bulk-work-with-a-script](references/bulk-work-with-a-script.md) |
| limit what a machine may reach, or find out why a download failed | [network-rules](references/network-rules.md) |

A page with no server or build (a report, a dashboard, a write-up, a small tool) needs no machine: publish_artifact puts it
online at once. Its playbooks are in the loaner-artifacts skill, and artifact_guide answers them over MCP.

lock_url puts a password on anything online (a deployment, a shared port, an artifact), with no change to the app;
list_urls shows what is online and what is locked.

## Rules

- A `202` or "still running" is not an error: the command goes on in the background. Follow it with get_command
  (wait 25) until its status is not running. Never run it again to "check" on it.
- Read `state` and `exitCode` before you say something worked: `done` only means it ended.
- Change existing files with edit_file (copy oldText from read_file, without the line numbers); write new ones with
  write_file, never echo or heredocs. Pass `-y` and similar flags so nothing waits for an answer.
- A download or API call that fails with "connection reset", or a 403 naming "loaner egress", may have been
  refused by the machine's network rules: the command's networkDenials (or get_network) say so, with the change that
  allows it. On a container machine only programs that use its HTTP proxy get out (curl, apt, pip, npm, git).
- Follow the `_links` in an answer instead of building addresses yourself. On an error, read `detail`: it says what
  to change.
- Label or name the machines you make (labels, name) so list_machines finds them after you lose track. Delete them
  when done; a forgotten one stops after it has been idle for `ttlMinutes` (extend_machine keeps one you need).
