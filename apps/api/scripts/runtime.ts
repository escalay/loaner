/** Writes what pages load as /_loaner/loaner-1.js from its TypeScript: the types taken out, two files made one. */
import { readFileSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const PAGE = '../src/features/artifacts/runtime/page.ts'
const CLIENT = '../../../packages/sdk/src/data.ts'
const OUT = '../src/features/artifacts/runtime/loaner-1.js'

/** Plain script text: no types, comments, imports or exports. */
const plain = (source: string) =>
  stripTypeScriptTypes(source)
    .replace(/^import .*$/gm, '')
    .replace(/^export /gm, '')
    .replace(/^\s*\/\*\*[\s\S]*?\*\/\s*$/gm, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{2,}/g, '\n')
    .trim()

export const runtimeSource = () => {
  // A server's own half of the client stays out of the page
  const client = read(CLIENT).split('/** The database of a deployed app')[0]!
  return `/* Loaner's page runtime, version 1: loaner.use('db') and loaner.use('user'). Made by \`pnpm page-runtime\`. */\n(() => {\n'use strict'\n${plain(client)}\n${plain(read(PAGE))}\n})()\n`
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  writeFileSync(new URL(OUT, import.meta.url), runtimeSource())
  console.log('Wrote loaner-1.js')
}
