/**
 * The examples /openapi.json shows, by operation: request bodies written here to work as they are (on a new machine,
 * sent twice), answers captured from a real run into `examples.gen.json` (`UPDATE_EXAMPLES=1 pnpm test examples`).
 * `test/examples.test.ts` sends every one and checks each against its schema.
 */
import type { OperationExamples } from './kit/index.js'
import ANSWERS from './examples.gen.json' with { type: 'json' }

const REQUESTS: Record<string, unknown> = {
  'POST /api/keys': { name: 'billing-app', scopes: ['read', 'write'] },
  'PATCH /api/features/{key}': { on: true },
  'PUT /api/v1/key-policies/{name}': {
    namePrefix: 'billing',
    maxMachines: 5,
    maxTtlMinutes: 120,
    networkModes: ['off', 'allowlist'],
  },
  'POST /api/v1/machines': {
    name: 'build-box',
    ifExists: 'return',
    labels: { team: 'search' },
    network: { mode: 'allowlist', allow: ['deb.debian.org', '*.github.com'] },
    ttlMinutes: 60,
  },
  'PATCH /api/v1/machines/{id}': { labels: { team: 'search', stage: 'review' }, ttlMinutes: 120 },
  'POST /api/v1/machines/{id}/copy': { from: 'build-box', path: '~', dest: '~/copied' },
  'POST /api/v1/machines/{id}/fork': { count: 2, commands: ['uname -m', 'head -1 /etc/os-release'], wait: 25 },
  'POST /api/v1/machines/{id}/commands': { cmd: 'uname -a && df -h /', wait: 20 },
  'POST /api/v1/machines/{id}/scripts': {
    script: 'for step in fetch build test; do\n  echo "$step: ok"\ndone',
    interpreter: 'bash',
    wait: 20,
  },
  'POST /api/v1/commands/{id}/input': { data: 'hello\n', eof: true },
  'POST /api/v1/commands/{id}/signal': { signal: 'INT' },
  'PUT /api/v1/machines/{id}/files': { content: "print('hello')\n" },
  'PATCH /api/v1/machines/{id}/files': { edits: [{ oldText: "print('hello')", newText: "print('hello, world')" }] },
  'POST /api/v1/machines/{id}/files/batch': {
    files: [
      { path: '~/app/main.py', content: "print('hello')\n" },
      { path: '~/app/README.md', content: '# app\n' },
    ],
  },
  'POST /api/v1/machines/{id}/ports/{port}/fetch': { method: 'GET', path: '/' },
  'POST /api/v1/machines/{id}/snapshots': { name: 'python-and-git' },
  'POST /api/v1/templates': { name: 'python', image: 'python:3.13-slim' },
  'POST /api/v1/deployments': { name: 'docs-site', upload: true, env: { SITE_TITLE: 'Docs' } },
  'POST /api/v1/machines/{id}/apps/{app}': { wait: 25 },
  'PATCH /api/v1/updates': { check: true },
  'POST /api/v1/updates/requests': {},
  'POST /api/v1/webhooks': { url: 'https://example.com/hooks/machines', types: ['machine.created', 'command.ended'] },
}

export const EXAMPLES: OperationExamples = Object.fromEntries(
  [...new Set([...Object.keys(REQUESTS), ...Object.keys(ANSWERS)])].map((operation) => [
    operation,
    { request: REQUESTS[operation], answers: (ANSWERS as Record<string, Record<string, unknown>>)[operation] },
  ]),
)
