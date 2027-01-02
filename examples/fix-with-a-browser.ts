/**
 * A sign-up page that breaks on submit, fixed the way a person would: start the app, drive it in a real browser
 * (Playwright's Chromium, from a template), try three fixes at once on copies of the machine, keep the copy whose
 * browser test passes, and share the fixed app at a public URL.
 *
 * On containers the browser comes from Playwright's own image; on wasm from Debian, slower, on any server.
 *
 *   LOANER_URL=https://loaner.example.com LOANER_KEY=… node fix-with-a-browser.ts      (RUNTIME=wasm for wasm machines)
 */
import { loanerClient, type LoanerClient, type MachineOptions } from 'loaner-sdk'
import { ensureTemplate } from './data-analysis.ts'

export const TEMPLATES = {
  container: {
    name: 'playwright',
    runtime: 'container',
    dockerfile:
      'FROM mcr.microsoft.com/playwright:v1.65.1-noble\nRUN mkdir -p /opt/pw && cd /opt/pw && npm install playwright-core@1.65.1\nENV NODE_PATH=/opt/pw/node_modules',
  },
  // A wasm machine's disk lives in its memory: a browser wants the most a machine may have
  wasm: {
    name: 'playwright-wasm',
    runtime: 'wasm',
    memoryMiB: 4096,
    dockerfile:
      'FROM debian\nRUN apt-get update && apt-get install -y --no-install-recommends chromium nodejs npm\nRUN mkdir -p /opt/pw && cd /opt/pw && npm install playwright-core@1.65.1\nENV NODE_PATH=/opt/pw/node_modules CHROMIUM=/usr/bin/chromium',
  },
} as const

/** The app: the form sends `email`, but the server reads `mail`, so every sign-up is refused. */
export const SERVER = `const http = require('node:http')
const page = '<form method="post" action="/signup"><input name="email" placeholder="email"><button>Sign up</button></form>'
http.createServer((req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8')
  if (req.method !== 'POST') return res.end(page)
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => {
    const email = new URLSearchParams(body).get('mail')
    if (!email) { res.statusCode = 400; return res.end('<p>Please give an email.</p>') }
    res.end('<h1>Welcome, ' + email + '</h1>')
  })
}).listen(3000)
`

/** The browser test: sign up as Ada, and expect to be welcomed by name. */
export const TEST = `const { chromium } = require('playwright-core')
;(async () => {
  // Playwright's image brings its own browser; on wasm it is Debian's
  const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM, args: ['--no-sandbox'] } : {})
  const page = await browser.newPage()
  await page.goto('http://localhost:3000')
  await page.fill('input[name=email]', 'ada@example.com')
  await page.click('button')
  const text = await page.textContent('body')
  await page.screenshot({ path: 'after.png' })
  await browser.close()
  console.log(text.trim())
  process.exit(text.includes('Welcome, ada@example.com') ? 0 : 1)
})()
`

/** Three ideas, as the sed that applies each. Only one reads the field the form sends. */
export const FIXES = {
  'trim the input': "s/.get('mail')/.get('mail')?.trim()/",
  'drop the check': 's/if (!email)/if (false)/',
  'read the right field': "s/.get('mail')/.get('email')/",
}

export const fixWithABrowser = async (
  loaner: LoanerClient,
  { runtime = 'container' }: { runtime?: NonNullable<MachineOptions['runtime']> } = {},
) => {
  const template = TEMPLATES[runtime]
  await ensureTemplate(loaner, template)
  const machine = await loaner.create({ template: template.name })
  try {
    await machine.files.writeMany({ '~/app/server.js': SERVER, '~/app/test.js': TEST })
    // The bug, seen in the browser first. Its server stops after: a wasm fork copies running processes too
    const before = await machine.run('node server.js & server=$!; sleep 1; node test.js; kill $server', {
      cwd: '~/app',
    })
    // Each fix on its own copy: apply it, start the app, run the browser test
    const copies = await machine.fork({
      cwd: '~/app',
      commands: Object.values(FIXES).map((fix) => `sed -i "${fix}" server.js && (node server.js &) && sleep 1 && node test.js`),
    })
    const results = Object.keys(FIXES).map((name, slot) => ({ name, passed: copies[slot]?.result?.ok ?? false }))
    const kept = copies.find((copy) => copy.result?.ok)?.machine
    await Promise.all(copies.map((copy) => copy.machine).filter((one) => one !== kept).map((one) => one.delete()))
    if (!kept) return { before: before.output.trim(), results, url: null }
    await kept.start('node server.js', { cwd: '~/app', timeoutSeconds: 0 })
    await kept.ports.wait(3000)
    return { before: before.output.trim(), results, url: await kept.ports.share(3000), kept }
  } finally {
    await machine.delete()
  }
}

if (import.meta.main) {
  const loaner = loanerClient({ url: process.env.LOANER_URL ?? 'http://localhost:4400', key: process.env.LOANER_KEY })
  const { before, results, url } = await fixWithABrowser(loaner, { runtime: process.env.RUNTIME === 'wasm' ? 'wasm' : 'container' })
  console.log(`before: ${before}`)
  for (const { name, passed } of results) console.log(`${passed ? '✓' : '✗'} ${name}`)
  console.log(url ? `the fixed app: ${url}` : 'no fix passed')
}
