# loaner

The TypeScript client for [Loaner](https://github.com/escalay/loaner): disposable Linux machines for AI agents, on
your own server.

```sh
npm install loaner-sdk
```

```ts
import { loanerClient } from 'loaner-sdk'

const machines = loanerClient({ url: 'https://loaner.example.com', key: process.env.LOANER_KEY })

await machines.templates.create({ name: 'py', image: 'python:3.13-slim' })   // once: waits until it is built
const machine = await machines.create({ template: 'py', network: { mode: 'allowlist', allow: ['pypi.org'] } })

const { ok, output } = await machine.run('python3 -c "print(6 * 7)"', { onOutput: (text) => process.stdout.write(text) })
await machine.files.write('~/app/main.py', 'print("hi")')
await machine.start('python3 -m http.server 8000', { timeoutSeconds: 0 })
await machine.ports.wait(8000)
const url = await machine.ports.share(8000)                                    // anyone with it reaches the server

const copies = await machine.fork({ commands: ['pytest -k fix_a', 'pytest -k fix_b'] })
await machine.delete()
```

## Deploy an app

```ts
const { url } = await machines.deployments.deploy('./site', { name: 'docs-site', env: { API_URL: 'https://…' } })
```

`deploy` packs the folder (inside a git repository what git keeps; never `node_modules`, `.git` or `.env` files),
uploads it, and waits until it is served at `url`, a URL of its name that stays the same when you deploy again. A
failed build throws `DeploymentFailed`, whose `card` has the `step` and the `error`. Next.js, Astro, Vite and any app
with a `start` script need nothing else. `deployments.logs(name, { of: 'app' })` reads what the running app prints;
`kind: 'app'` keeps it running until `deployments.delete(name)`. `deployments.create` deploys a git repository or a
folder on a machine instead.

## Notes

- `run` follows a command however long it takes (the API's 202s and waits are handled), and returns every byte it
  printed with its `exitCode`. `start` answers at once for servers and watchers (`wait`, `kill`, `send`).
- A refused call throws `LoanerError` with the API's `status`, `code` and `detail` (which says what to change).
- `fetch` in the options takes any fetch: tests pass an app's own (`apps/api/test/sdk.test.ts`).


It needs only `fetch` (Node 20 or newer). MIT licensed.
