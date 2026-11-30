/**
 * The README's recording: a machine, a bug, three fixes tried at once on copies of it, the passing copy kept and its
 * server shared, then everything handed back. `record.sh` runs it under VHS against a local Loaner.
 */
import { loanerClient } from 'loaner-sdk'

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

const FIXES = { plus: 's/-/+/', times: 's/-/*/', swapped: 's/$1 - $2/$2 - $1/' }
const SERVER = `while true; do printf 'HTTP/1.0 200 OK\\r\\n\\r\\nhello from a loaner machine\\n' | socat - TCP-LISTEN:8000,reuseaddr; done`

let since = performance.now()
const machine = await loaner.create({ runtime: 'container' })
await step(`make a machine ${dim(`${machine.id}, ${seconds(since)}`)}`)
await machine.files.write('~/calc.sh', 'echo $(( $1 - $2 ))\n')
await step(`write calc.sh, with a bug ${dim('echo $(( $1 - $2 ))')}`)

await step('fork it 3 ways, one fix on each copy, and test them all at once')
since = performance.now()
const copies = await machine.fork({
  commands: Object.values(FIXES).map((fix) => `sed -i '${fix}' ~/calc.sh && test "$(sh ~/calc.sh 2 3)" = 5`),
})
Object.keys(FIXES).forEach((name, slot) =>
  console.log(`    ${name.padEnd(8)} ${copies[slot]?.result?.ok ? green('✓ sh calc.sh 2 3 = 5') : red('✗ fails')}`),
)
console.log(`    ${dim(seconds(since))}`)

const winner = copies.find((copy) => copy.result?.ok)!.machine
await Promise.all([machine, ...copies.map((copy) => copy.machine).filter((one) => one !== winner)].map((one) => one.delete()))
await step('keep the copy that passed, hand back the rest')

await winner.start(SERVER, { timeoutSeconds: 0 })
await winner.ports.wait(8000)
const url = await winner.ports.share(8000)
const page = await winner.ports.fetch(8000, '/')
await step(`share its server ${dim('port 8000')}`)
console.log(`    ${url} ${dim('→')} ${page.body.trim()}`)

await winner.delete()
await step('hand it back')
