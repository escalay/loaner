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
  'POST /api/v1/artifacts': {
    label: 'First version',
    files: [
      {
        path: 'index.html',
        content:
          '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Team lunch</title><link rel="stylesheet" href="site.css"><h1>Team lunch</h1>',
      },
      { path: 'site.css', content: 'h1 { color: #2f6b4a }' },
    ],
  },
  'POST /api/v1/artifacts/{name}/versions': {
    baseVersion: 1,
    label: 'Add a stylesheet',
    files: [{ path: 'site.css', content: 'h1 { color: #2f6b4a }' }],
  },
  'POST /api/v1/artifacts/{name}/edits': {
    baseVersion: 1,
    edits: [{ oldText: '<h1>Team lunch</h1>', newText: '<h1>Team lunch, Friday</h1>' }],
  },
  'POST /api/v1/artifacts/{name}/restore': { baseVersion: 1, version: 1 },
  'POST /api/v1/artifacts/{name}/people': { name: 'Ana', level: 'write' },
  'PATCH /api/v1/artifacts/{name}/people/{person}': { name: 'Nour' },
  'POST /api/v1/artifacts/{name}/people/{person}/links': { endOthers: false },
  'POST /api/v1/artifact-uploads': { title: 'Team lunch' },
  'POST /api/v1/data/{name}/query': {
    collection: 'votes',
    where: [{ field: 'place', op: '==', value: 'soup' }],
    limit: 20,
  },
  'POST /api/v1/data/{name}/write': { ops: [{ op: 'merge', path: 'options/o1', data: { title: 'The soup place' } }] },
  'PUT /api/v1/data/{name}/rules': {
    rules: [
      { path: 'votes', read: 'view', write: 'admin' },
      { path: 'votes/{self}', write: 'write' },
    ],
  },
  'POST /api/v1/data/{name}/restore': { day: '2027-01-02' },
  'PUT /api/v1/urls/{name}/password': { password: 'green kettle' },
  'POST /api/v1/machines/{id}/ports/{port}/share': { password: 'green kettle' },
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
