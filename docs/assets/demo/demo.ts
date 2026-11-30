/**
 * The README's recording: a machine from the Playwright template, a sign-up form with a bug, a real Chromium showing
 * it, three fixes tried at once on copies, the copy the browser passes kept and shared, then everything handed back.
 * The app, the browser test and the fixes are examples/fix-with-a-browser.ts's. `record.sh` runs it under VHS.
 */
import { loanerClient } from 'loaner-sdk'
import { ensureTemplate } from './examples/data-analysis.ts'
import { FIXES, SERVER, TEMPLATES, TEST } from './examples/fix-with-a-browser.ts'

const loaner = loanerClient({ url: process.env.LOANER_URL ?? 'http://localhost:4400', key: process.env.LOANER_KEY })
const paint = (code: number) => (text: string) => `\x1b[${code}m${text}\x1b[0m`
const [dim, green, red] = [paint(2), paint(32), paint(31)]
// A pause after each step so the recording can be read; the times it prints are measured without them
const pause = () => new Promise((done) => setTimeout(done, 900))
const step = async (text: string) => {
  console.log(`${green('›')} ${text}`)
  await pause()
}
const seconds = (since: number) => `${((performance.now() - since) / 1000).toFixed(1)} s`
const START = '(node server.js &) && sleep 1 && node test.js'

// Built before the recording (record.sh): this finds it ready
await ensureTemplate(loaner, TEMPLATES.container)
let since = performance.now()
const machine = await loaner.create({ template: TEMPLATES.container.name })
await step(`a machine with Node and Chromium ${dim(`${machine.id}, ${seconds(since)}`)}`)
await machine.files.writeMany({ '~/app/server.js': SERVER, '~/app/test.js': TEST })
await step(`write a sign-up app, with a bug ${dim("the form sends 'email', the server reads 'mail'")}`)
const before = await machine.run('node server.js & server=$!; sleep 1; node test.js; kill $server', { cwd: '~/app' })
await step(`sign up in a real browser ${red(`✗ ${before.output.trim()}`)}`)

await step('fork it 3 ways, one fix on each copy, the browser test on each')
since = performance.now()
const copies = await machine.fork({
  cwd: '~/app',
  commands: Object.values(FIXES).map((fix) => `sed -i "${fix}" server.js && ${START}`),
})
Object.keys(FIXES).forEach((name, slot) => {
  const result = copies[slot]?.result
  const said = result?.output.trim() ?? 'no answer'
  console.log(`    ${name.padEnd(21)} ${result?.ok ? green(`✓ ${said}`) : red(`✗ ${said}`)}`)
})
console.log(`    ${dim(seconds(since))}`)

const kept = copies.find((copy) => copy.result?.ok)!.machine
await Promise.all([machine, ...copies.map((copy) => copy.machine).filter((one) => one !== kept)].map((one) => one.delete()))
await step('keep the copy that passed, hand back the rest')

await kept.start('node server.js', { cwd: '~/app', timeoutSeconds: 0 })
await kept.ports.wait(3000)
await step(`share the fixed app ${dim(await kept.ports.share(3000))}`)

await kept.delete()
await step('hand it back')
