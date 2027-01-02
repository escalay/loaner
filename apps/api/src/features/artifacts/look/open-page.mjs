// Runs inside a machine of the `browser` template: opens a page in headless Chromium at two widths, and prints what went
// wrong as JSON. Speaks the DevTools protocol over Node's own WebSocket, so it needs nothing installed.
// Input on stdin: { url, origin?, enter?, from? } (origin: where the page's host is reached when its name leads nowhere from
// here; enter: a path that lets the browser in first, past a lock or as someone; from: how far down the pictures start).
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import http from 'node:http'

const input = JSON.parse(
  await new Promise((resolve) => {
    let text = ''
    process.stdin.on('data', (part) => (text += part)).on('end', () => resolve(text))
  }),
)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** A connection to `to`, through the machine's proxy when it has one: the only way out of it. */
const connect = (to) =>
  new Promise((resolve, reject) => {
    const proxy = new URL(process.env.http_proxy ?? 'http://127.0.0.1:3128')
    http
      .request({ host: proxy.hostname, port: proxy.port, method: 'CONNECT', path: `${to.hostname}:${to.port || 80}` })
      .on('connect', (answer, socket) =>
        answer.statusCode === 200
          ? resolve(socket)
          : reject(new Error(`the machine's network answered ${answer.statusCode}`)),
      )
      .on('error', reject)
      .end()
  })
/** Hands requests to `origin` under the page's own host name, for a server whose shared names don't resolve here. */
const relay = async (page, origin) => {
  const server = http.createServer(async (req, res) => {
    try {
      const socket = await connect(new URL(origin))
      const sent = http.request(
        {
          createConnection: () => socket,
          method: req.method,
          path: req.url,
          headers: { ...req.headers, host: page.host, connection: 'close' },
        },
        (answer) => {
          res.writeHead(answer.statusCode, answer.headers)
          answer.pipe(res)
        },
      )
      sent.on('error', () => res.destroy())
      req.pipe(sent)
    } catch (error) {
      res.writeHead(502).end(error.message)
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${server.address().port}`
}

const page = new URL(input.url)
const base = input.origin ? await relay(page, input.origin) : page.origin
const address = `${base}${page.pathname}${page.search}`

const browser = spawn(
  'chromium',
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--no-first-run',
    '--remote-debugging-port=9222',
    '--user-data-dir=/tmp/browser',
    ...(process.env.http_proxy ? [`--proxy-server=${process.env.http_proxy}`, '--proxy-bypass-list=127.0.0.1'] : []),
    'about:blank',
  ],
  { stdio: 'ignore' },
)
let target
for (let tries = 0; tries < 100 && !target; tries++) {
  await sleep(100)
  target = await new Promise((resolve) =>
    http
      .get('http://127.0.0.1:9222/json/list', (res) => {
        let text = ''
        res
          .on('data', (part) => (text += part))
          .on('end', () => resolve(JSON.parse(text).find((one) => one.type === 'page')))
      })
      .on('error', () => resolve(undefined)),
  )
}
if (!target) {
  console.log(JSON.stringify({ failed: 'The browser did not start.' }))
  process.exit(1)
}

const socket = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve) => socket.addEventListener('open', resolve))
let id = 0
const waiting = new Map()
const problems = []
const urls = new Map()
const note = (kind, text) => {
  const found = String(text).replaceAll(base, '').slice(0, 300)
  if (!problems.some((one) => one.kind === kind && one.text === found) && problems.length < 30)
    problems.push({ kind, text: found })
}
const send = (method, params = {}) =>
  new Promise((resolve) => {
    waiting.set(++id, resolve)
    socket.send(JSON.stringify({ id, method, params }))
  })
let loaded = () => {}
let pending = 0
socket.addEventListener('message', ({ data }) => {
  const { id: answered, result, error, method, params } = JSON.parse(data)
  if (answered) {
    const answer = waiting.get(answered)
    waiting.delete(answered)
    if (typeof answer === 'function') answer(result ?? { error })
    return
  }
  if (method === 'Page.loadEventFired') loaded()
  if (method === 'Runtime.exceptionThrown')
    note(
      'script error',
      params.exceptionDetails.exception?.description?.split('\n').slice(0, 2).join(' ') ?? params.exceptionDetails.text,
    )
  if (method === 'Runtime.consoleAPICalled' && params.type === 'error')
    note('console error', params.args.map((one) => one.value ?? one.description ?? '').join(' '))
  if (method === 'Log.entryAdded' && params.entry.level === 'error' && params.entry.source === 'security')
    note(
      'blocked',
      params.entry.text.split(' violates the following')[0].replace(/\.$/, '') + ' is not allowed on an artifact.',
    )
  if (method === 'Network.requestWillBeSent') {
    urls.set(params.requestId, params.request.url)
    if (!params.request.url.includes('/_loaner/live')) pending++
  }
  if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') pending = Math.max(0, pending - 1)
  // What the page's policy blocked is said already, with the rule that did
  if (method === 'Network.loadingFailed' && !params.canceled && params.blockedReason !== 'csp')
    note(
      params.blockedReason ? 'blocked' : 'not loaded',
      `${urls.get(params.requestId)}: ${params.blockedReason ?? params.errorText}`,
    )
  if (
    method === 'Network.responseReceived' &&
    params.response.status >= 400 &&
    !params.response.url.endsWith('/favicon.ico')
  )
    note('not loaded', `${params.response.url} answered ${params.response.status}`)
})
for (const domain of ['Page', 'Runtime', 'Log', 'Network']) await send(`${domain}.enable`)

if (input.enter) {
  const open = new Promise((resolve) => (loaded = resolve))
  await send('Page.navigate', { url: `${base}${input.enter}?next=/_loaner/theme-1.css` })
  await Promise.race([open, sleep(5_000)])
  // A personal link opens the page on its way in: only the visits below count
  problems.length = 0
}

/** As tall as one picture gets: models that read images shrink a taller one until its text is gone. */
const PICTURE = 2000
const { from = 0 } = input
const tall = {}

/** Loads the page at a width and waits until it has gone quiet. */
const visit = async ({ name, width, height, mobile, dark }) => {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile })
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }],
  })
  const load = new Promise((resolve) => (loaded = resolve))
  pending = 0
  const went = await send('Page.navigate', { url: address })
  if (went.errorText) note('not loaded', `${page.href}: ${went.errorText}`)
  await Promise.race([load, sleep(10_000)])
  for (let quiet = 0, tries = 0; quiet < 4 && tries < 40; tries++) {
    await sleep(100)
    quiet = pending ? 0 : quiet + 1
  }
  await sleep(300)
  const { result } = await send('Runtime.evaluate', {
    returnByValue: true,
    expression: `({
      title: document.title,
      wide: document.documentElement.scrollWidth - ${width},
      tall: Math.min(6000, document.documentElement.scrollHeight),
      words: document.body ? document.body.innerText.trim().length : 0,
      widest: [...document.querySelectorAll('body *')].filter((one) => {
        const box = one.getBoundingClientRect()
        if (box.right <= ${width} + 1 || !box.width) return false
        for (let up = one.parentElement; up && up !== document.body; up = up.parentElement)
          if (/auto|scroll|hidden|clip/.test(getComputedStyle(up).overflowX)) return false
        return true
      }).slice(0, 3).map((one) => one.tagName.toLowerCase() + (one.id ? '#' + one.id : '') + (typeof one.className === 'string' && one.className ? '.' + one.className.trim().split(/\\s+/).join('.') : '')),
    })`,
  })
  const seen = result?.value ?? { title: '', wide: 0, tall: height, words: 0, widest: [] }
  if (seen.wide > 1)
    note(
      'too wide',
      `At ${width} px wide the page scrolls sideways by ${seen.wide} px${seen.widest.length ? ` (${seen.widest.join(', ')})` : ''}.`,
    )
  if (!seen.words) note('empty', `At ${width} px wide the page shows no text.`)
  // Scrolled through once, for what only appears when it comes into view
  await send('Runtime.evaluate', {
    awaitPromise: true,
    expression: `(async () => {
      for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 20000); y += innerHeight) {
        scrollTo(0, y)
        await new Promise((done) => setTimeout(done, 60))
      }
      scrollTo(0, 0)
      await new Promise((done) => setTimeout(done, 200))
    })()`,
  })
  const y = Math.min(from, Math.max(0, seen.tall - 200))
  const shot = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: { x: 0, y, width, height: Math.min(PICTURE, Math.max(height, seen.tall) - y), scale: 1 },
  })
  if (shot.data) writeFileSync(`/tmp/${name}.png`, Buffer.from(shot.data, 'base64'))
  tall[name] = seen.tall
  return seen.title
}

const title = await visit({ name: 'desktop', width: 1280, height: 800, mobile: false, dark: false })
await visit({ name: 'phone', width: 375, height: 760, mobile: true, dark: true })
console.log(JSON.stringify({ title, problems, tall }))
browser.kill()
process.exit(0)
