# @unkernel-agent/machines-sdk

A TypeScript client for the Machines API: disposable Linux machines from code.

```ts
import { machinesClient } from '@unkernel-agent/machines-sdk'

const machines = machinesClient({ url: 'https://machines.example.com', key: process.env.MACHINES_KEY })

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

- `run` follows a command however long it takes (the API's 202s and waits are handled), and returns every byte it
  printed with its `exitCode`. `start` answers at once for servers and watchers (`wait`, `kill`, `send`).
- A refused call throws `MachinesError` with the API's `status`, `code` and `detail` (which says what to change).
- `fetch` in the options takes any fetch: tests pass an app's own (`apps/machines-api/test/sdk.test.ts`).
