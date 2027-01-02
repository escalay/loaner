# Loaner

Disposable Linux machines for AI agents, self-hosted: the API (`apps/api`, one Docker image with its own engine), its
TypeScript SDK (`packages/sdk`, npm `loaner-sdk`), and a demo (`apps/desktop`): unkernel's browser desktop with an agent
chat docked on the left, whose agent types its commands into a visible `agent` terminal tab.

## Commands

```sh
pnpm install
pnpm dev                # the API at http://localhost:4400 (/docs, /llms.txt, /mcp)
pnpm desktop            # the demo desktop at http://localhost:8080 (an OpenRouter key: below)
pnpm test               # vitest: packages/*/src/**/*.test.ts
pnpm test:integration   # boots real Debian in Node (unkernel npm package) and runs the machine contract
pnpm -C apps/api gate   # the API's typecheck, lint, format and tests (real machines and containers; ~35 s)
pnpm image             # the image built from this checkout, run as a release runs it (deploy/compose)
```

The demo's chat reads an OpenRouter key from `vendor/unkernel/web/.env.local` (`VITE_OPENROUTER_KEY=…`), which git
ignores; without it, the chat's own picker asks for a provider. Never commit a key or print one.

## Layout

| Path | What |
|---|---|
| `packages/machine` | `Machine`: run, readFile, writeFile, listDir, on(event). `desktopMachine` types into a visible tab via `window.KW`; `sdkMachine` wraps any kernel handle with no UI. `machine-contract.ts` is the suite every adapter passes |
| `packages/agent` | `machineTools(machine)` (zod, defined once, `readOnly` hints), `systemPrompt`, `toPiTools` for agentak, `publishWebMcp` for `document.modelContext` |
| `packages/sdk` | `loanerClient`: the TypeScript client for the Loaner (create, run followed to the end, files, ports, fork, templates); tested in `apps/api/test/sdk.test.ts` |
| `apps/desktop` | the demo: starts `vendor/unkernel/web` (our additions there: `web/src/agent/`, `web/src/apps/agents/agent.ts`) with `packages/agent-ui` |
| `packages/agent-ui` | `AgentWindow`: agentak's `ChatPanel` + Pi session over any `Machine` |
| `apps/api` | api-kit app (Node): machines (labels, names, fork, keep-alive, network rules), commands and scripts (201/202, `?wait=25`, output by offset / SSE / Range, `errorLines`), files (edit, search, batch, tar), ports (wait, list), snapshots, `monitor`, install recipes (`apps`, `pnpm recipes` regenerates `catalog.gen.ts`), an event feed and webhooks, made keys with a policy (`access`), over REST and `/mcp`. Its own `AGENTS.md` covers the kit and its layers: `src/kit/`, `src/features/`, and `src/drivers/` (what runs a machine: `unkernel`, wasm in this process, or `docker`, containers on any engine). The event feed and webhooks are the kit's `events` and `webhooks` parts (`src/kit/`), offered from here |
| `docs/artifacts.md` | pages online with no machine, their database and people: `apps/api/src/features/artifacts` and `features/data`. After changing `packages/sdk/src/data.ts` or `runtime/page.ts`, run `pnpm -C apps/api page-runtime`. A new tool for artifacts, data or URLs also gets an SDK method and a row in the `loaner-artifacts` skill: tests fail without them |
| `docs/backups.md` | what to copy off a server and how to start again from it: `apps/api/src/features/updates/copies.ts` |
| `examples` | runnable SDK programs (`node <file>.ts` next to `npm install loaner-sdk`); `apps/api/test/runnable-examples.test.ts` runs the quick ones on wasm machines in the gate, and the template ones on both runtimes with `SLOW_EXAMPLES=1` |
| `deploy` | `compose/` (the release's compose file: Caddy with on-demand certificates for shared ports, the updater), `engines/` (several engines), `install.sh` (the one-line installer; piped into `sh`, so nothing in it may read stdin) |
| `docs` | `architecture.md` (how it fits together), `benchmarks.md` (timed with `scripts/bench.ts`, limits found with `scripts/stress*.ts`; rerun them when the numbers may have moved), `roadmap.md`, `releases/<version>.md` (leads a release's notes), `assets/` (the README's recording, remade with `docs/assets/demo/record.sh`, and the social card) |
| `vendor/unkernel` | git subtree of pithings/unkernel. Our additions: `web/src/agent/`, `web/src/apps/agents/agent.ts` |
| `vendor/agentak` | git subtree of pithings/agentak (the npm package is an empty placeholder). Rebuild after edits: `pnpm -C vendor/agentak build` |

## Invariants

- Upstream files in `vendor/` stay untouched except: the agent registration line in `web/src/apps/agents/index.ts`,
  `web/package.json` deps, `web/src/env.d.ts`, and the deleted `vendor/unkernel/pnpm-workspace.yaml`. Its settings
  live in the root `pnpm-workspace.yaml`, and Vite's file guard broke while it existed.
- In agentak, the `greeting` and `placeholder` props (agent-chat, chat, empty, composer, session, vue) are ours: offer
  them upstream.
- Pull upstream with `git subtree pull --prefix vendor/<name> https://github.com/pithings/<name> main --squash`.
- `run` knows a command ended from the `[#N exit S]` line bash prints before each prompt
  (`packages/machine/src/prompt-marker.ts`). The tab runs bash (Debian), not ash.
- The page reaches its internals only through `window.KW`, `wm.ts` and `termtabs.ts`. `KW.agentMachine()` is the
  test hook.

## Gotchas

- Anthropic models fail through OpenRouter in a browser: agentak sends Anthropic SDK headers to `/messages`, and
  OpenRouter's CORS preflight rejects them. Use a model on the OpenAI-style API (Gemini, GPT, GLM, Kimi).
- agentak asks for the model's whole context as `max_tokens`. `AgentWindow` caps it at 16k through `streamFn`, or a
  capped key answers 402.
- A reboot or a settings change reloads the page. The chat keeps its history (`browserStorage`), and the agent tab is
  reopened on the next run.
- The page publishes its tools over WebMCP (`document.modelContext.registerTool`). Chrome needs WebMCP enabled;
  without it nothing is published and nothing fails. Calls through WebMCP type into the same agent tab.
- The Loaner keeps wasm machines in its own process: a restart ends them, and their commands read `lost` with
  the reason. Container machines (`DRIVERS=docker`) outlive it and are adopted again on the next start; only their
  running commands are lost.
- A container machine's network goes through the docker driver's egress gateway, an HTTP proxy: curl, apt, pip, npm
  and git get out, raw sockets and DNS lookups don't (`capabilities.egress: "proxy"`). The docker tests need a Docker
  engine and skip without one.
- Machine networking goes through a Wisp server inside the API (`src/drivers/unkernel/wisp.ts`, 127.0.0.1, one token per
  machine), which applies each machine's policy. Inside the guest a refused connection is only a reset, so refusals
  surface on the command (`networkDenials`), `GET …/network` and the `network.denied` event. A snapshot keeps whether
  the machine had a network device; its copies must match. Wisp v1 has no half-close: the guest's FIN is never forwarded, so a remote that
  waits for end-of-file before it answers hangs.
- stdout and stderr stay merged in write order (`exec 2>&1`): read as two streams they arrived out of order in 269 of
  300 runs, so there is no separate stderr; `output.errorLines` finds the error instead.
- MCP answers a slow call as a task (the kit's Tasks extension) only when that `tools/call` declares it. Claude Code
  2.1.332 declares it on every request but `tools/call` in a one-shot `claude -p "…"`; an interactive session, or
  `claude -p --input-format stream-json` with `CLAUDE_AUTO_BACKGROUND_TASKS=1`, gets tasks (checked through a logging
  proxy: 14 `tasks/get` polls over a 70 s command). Otherwise it is the "still working, call get_command" text.
- `AUTH=keys` asks every caller for a key (the API test runs that way); unset, the API and MCP are open. A key made
  through `POST /api/keys` reaches only what it made (`features/access/`).
