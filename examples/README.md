# Examples

Each file is a whole program using the TypeScript SDK. Copy one next to the SDK and run it with Node 24 or newer:

```sh
npm install loaner-sdk
LOANER_URL=https://loaner.example.com LOANER_KEY=… node parallel-fixes.ts
```

| File | What it shows |
|---|---|
| [parallel-fixes.ts](parallel-fixes.ts) | Three fixes for one bug tried at once, each on its own copy of the machine, and the one whose check passes |
| [share-a-server.ts](share-a-server.ts) | A web server started in a machine and shared at a public URL anyone can open |
| [locked-down.ts](locked-down.ts) | A machine that may reach Debian's package mirror and nothing else |
| [data-analysis.ts](data-analysis.ts) | A Python box built once as a template (pandas, matplotlib), then three questions about the same data, one copy each |
| [fix-with-a-browser.ts](fix-with-a-browser.ts) | A Node + Playwright box: a sign-up form a real Chromium fails, three fixes on three copies, the passing one shared |

Every example runs on container machines by default and on wasm machines with `RUNTIME=wasm`. Wasm needs no Docker
on the server and is slower: the first run of a template example builds it from Debian packages (about 5 minutes for
the Python box, 3 for the browser), and every run after that starts from the saved build (19 s and 70 s, against 3 s
and 7.5 s on containers). A wasm machine keeps its
disk in its memory, so those templates ask for 3 and 4 GiB.

`LOANER_KEY` is the admin key, or a key made for an app with `POST /api/keys`, which sees only the machines it made.
`apps/api/test/runnable-examples.test.ts` runs them against a real server, so they keep working as the API changes:
the quick ones on every change, the template ones with `SLOW_EXAMPLES=1`.

## Deploy an app

Three apps to put online with one command, each kept at a URL of its name:

```sh
npx loaner-sdk auth login https://loaner.example.com
npx loaner-sdk deploy examples/deploy-hono --env GREETING=me    # prints https://deploy-hono-…
```

| Folder | What Loaner does with it |
|---|---|
| [deploy-hono](deploy-hono) | An API: installs it and runs its `start` script on `$PORT` |
| [deploy-next](deploy-next) | Next.js: `next build`, then `next start` |
| [deploy-astro](deploy-astro) | A static Astro site: `astro build`, then serves `dist/` |

None of them has a setting for Loaner: it reads what to run from `package.json`. The same from code is
`loaner.deployments.deploy('examples/deploy-hono', { name: 'deploy-hono' })`.
`apps/api/test/deploy-examples.test.ts` deploys them on a server with Docker: Hono on every change, the others with
`SLOW_EXAMPLES=1`.

## Claude Code, over MCP

No code at all: add the server, and the agent gets every operation as a tool.

```sh
claude mcp add --transport http loaner https://loaner.example.com/mcp
```

The first call opens a sign-in page; approve it with the admin key. Then ask for the job in plain words, for example:
"On a new machine, write calc.py with an add function that subtracts by mistake and a test for it, try three fixes
in parallel on copies of the machine, keep the copy whose test passes and delete the rest."
