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

`LOANER_KEY` is the admin key, or a key made for an app with `POST /api/keys`, which sees only the machines it made.
`apps/api/test/runnable-examples.test.ts` runs every file here against a real server, so they keep working as the
API changes.

## Claude Code, over MCP

No code at all: add the server, and the agent gets every operation as a tool.

```sh
claude mcp add --transport http loaner https://loaner.example.com/mcp
```

The first call opens a sign-in page; approve it with the admin key. Then ask for the job in plain words, for example:
"On a new machine, write calc.py with an add function that subtracts by mistake and a test for it, try three fixes
in parallel on copies of the machine, keep the copy whose test passes and delete the rest."
