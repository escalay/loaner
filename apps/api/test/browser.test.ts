/**
 * The pages themselves, in a real Chrome: several people on one page at once, what a visitor may do, a new version
 * arriving, a password. What a browser enforces (cookies, the content policy, the same origin) is only true in one.
 * CI's runners have Chrome, and there a missing one fails; elsewhere without it these are skipped.
 */
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loanerClient } from '../../../packages/sdk/src/index.js'
import { createApp } from '../src/app.js'
import { testDb } from '../src/kit/index.js'

const ADMIN = 'admin-key-for-the-browser-test'
const CHROME = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((path) => path && existsSync(path))
const SECONDS = 1_000
const TEST_TIME = { timeout: 30 * SECONDS }
let server: ReturnType<typeof serve>
let chrome: Browser
let loaner: ReturnType<typeof loanerClient>

/** Someone with a browser of their own, and everything their page complained about. */
const person = async (url: string) => {
  const page = await (await chrome.newContext()).newPage()
  page.setDefaultTimeout(8 * SECONDS)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(String(error)))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  await page.goto(url)
  return { page, errors }
}
const shows = (page: Page, selector: string) =>
  expect.poll(() => page.locator(selector).innerText(), { timeout: 8_000 })

describe.skipIf(!CHROME && !process.env.CI)('in a real browser', TEST_TIME, () => {
  beforeAll(async () => {
    const app = await createApp({
      db: await testDb(),
      env: { AUTH: 'keys', ADMIN_KEY: ADMIN, STATE_DIR: mkdtempSync(join(tmpdir(), 'browser-')) },
    })
    const url = await new Promise<string>((resolve) => {
      server = serve({ fetch: app.fetch, port: 0 }, ({ port }) => resolve(`http://localhost:${port}`))
    })
    loaner = loanerClient({ url, key: ADMIN })
    if (!CHROME) throw new Error('No Chrome on this runner: install google-chrome, or set CHROME_PATH')
    chrome = await chromium.launch({ executablePath: CHROME })
  }, 30 * SECONDS)
  afterAll(async () => {
    await chrome?.close()
    server?.close()
  })

  it('the tracker: what one person adds and moves, everyone sees; a visitor only looks', async () => {
    const { artifacts } = loaner
    const { text } = await artifacts.guide('starter-tracker')
    const { name, url, warnings } = await artifacts.publish({ 'index.html': text })
    expect(warnings).toEqual([])
    const [ana, ben] = await Promise.all(
      ['Ana', 'Ben'].map(async (who) => person((await artifacts.invite(name, who)).link)),
    )
    const visitor = await person(url)

    await ana!.page.getByRole('button', { name: 'Add a job' }).click()
    await ana!.page.getByLabel('What needs doing').fill('<b>Fix</b> the brake')
    await ana!.page.getByLabel('Who takes it').selectOption({ label: 'Ben' })
    await ana!.page.getByRole('button', { name: 'Save' }).click()
    for (const { page } of [ana!, ben!, visitor]) await shows(page, '#board').toContain('<b>Fix</b> the brake')

    await ben!.page.getByRole('button', { name: 'Start' }).click()
    for (const { page } of [ana!, ben!, visitor]) await shows(page, '#board').toContain('In repair (1)')
    expect(await visitor.page.getByRole('button').count()).toBe(0)
    // The page hides its buttons; the server is what says no
    const refused = await visitor.page.evaluate(async () => {
      const { use } = (globalThis as unknown as { loaner: { use: (name: string) => Promise<any> } }).loaner
      return (await use('db'))
        .collection('jobs')
        .add({ title: 'Sneaked in' })
        .then(
          () => 'written',
          (error: { code: string }) => error.code,
        )
    })
    expect(refused).toBe('forbidden')
    expect([...ana!.errors, ...ben!.errors]).toEqual([])
  })

  it('the poll: one vote each, changed by nobody else, counted on every page', async () => {
    const { artifacts } = loaner
    const { name } = await artifacts.publish({ 'index.html': (await artifacts.guide('starter-poll')).text })
    await artifacts.data(name).setRules([
      { path: 'votes', read: 'view', write: 'self' },
      { path: 'votes/{self}', write: 'write' },
    ])
    const invited = await Promise.all(['Ana', 'Ben', 'Chris'].map((who) => artifacts.invite(name, who)))
    const pages = await Promise.all(invited.map(({ link }) => person(link)))
    await Promise.all(pages.map(({ page }) => page.locator('#place-soup').click()))
    for (const { page } of pages) await shows(page, '#summary').toBe('3 votes so far')
    await pages[1]!.page.locator('#place-pizza').click()
    for (const { page } of pages) await shows(page, '#place-soup strong').toBe('2')
    await shows(pages[0]!.page, '#place-pizza').toContain('Ben')
    expect(pages.flatMap(({ errors }) => errors)).toEqual([])
  })

  it('a new version arrives by itself, and waits for someone who is typing', async () => {
    const { artifacts } = loaner
    const source = (words: string) =>
      `<!doctype html><title>News</title><h1>${words}</h1><input aria-label="Name"><script src="/_loaner/loaner-1.js"></script>`
    const { name, url } = await artifacts.publish({ 'index.html': source('First') })
    const [reading, typing] = await Promise.all([person(url), person(url)])
    await typing.page.getByLabel('Name').pressSequentially('Half a na')
    // Each page listens once its stream is open
    await reading.page.waitForTimeout(500)
    await artifacts.edit(name, [{ oldText: 'First', newText: 'Second' }], { baseVersion: 1 })
    await shows(reading.page, 'h1').toBe('Second')
    await typing.page.getByText('This page was updated.').waitFor()
    expect(await typing.page.getByLabel('Name').inputValue()).toBe('Half a na')
    // Offline while the next one came out, like a phone in a pocket: it catches up when it is back
    await reading.page.context().setOffline(true)
    await artifacts.edit(name, [{ oldText: 'Second', newText: 'Third' }], { baseVersion: 2 })
    await reading.page.context().setOffline(false)
    await shows(reading.page, 'h1').toBe('Third')
  })

  it('a locked page asks once, and keeps its look and its files behind the password', async () => {
    const { url } = await loaner.artifacts.publish(
      { 'index.html': '<!doctype html><title>Plans</title><h1>Secret plans</h1>', 'plan.json': '{"a":1}' },
      { password: 'green kettle' },
    )
    const { page } = await person(url)
    expect(await page.content()).not.toContain('Secret plans')
    await page.getByLabel('Password').fill('red kettle')
    await page.getByRole('button', { name: 'Open' }).click()
    await page.getByRole('alert').waitFor()
    await page.getByLabel('Password').fill('green kettle')
    await page.getByRole('button', { name: 'Open' }).click()
    await shows(page, 'h1').toBe('Secret plans')
    await page.goto(`${url}/plan.json`)
    expect(await page.content()).toContain('"a":1')
  })

  it('a page reaches nothing but its own host, and never another artifact', async () => {
    const other = await loaner.artifacts.publish({ 'index.html': '<title>Other</title>' })
    const mine = await loaner.artifacts.publish({ 'index.html': '<!doctype html><title>Mine</title><h1>Mine</h1>' })
    const { page } = await person(mine.url)
    const tried = await page.evaluate(
      async (address) =>
        fetch(address).then(
          () => 'reached',
          () => 'blocked',
        ),
      other.url,
    )
    expect(tried).toBe('blocked')
  })
})
