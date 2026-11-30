/**
 * Start a web server in a machine and give it a public URL that anyone can open, then take the URL away again.
 * The URL works once the server's DNS has `*.<PUBLIC_HOST>` (docs/architecture.md, "A shared port").
 *
 *   LOANER_URL=https://loaner.example.com LOANER_KEY=… node share-a-server.ts      (RUNTIME=wasm for a wasm machine)
 */
import { loanerClient, type LoanerClient, type MachineOptions } from 'loaner-sdk'

export const shareAServer = async (
  loaner: LoanerClient,
  { keep = false, runtime = 'container' }: { keep?: boolean } & Pick<MachineOptions, 'runtime'> = {},
) => {
  const machine = await loaner.create({ runtime })
  await machine.run('sudo apt-get update -qq && sudo apt-get install -y -qq python3 >/dev/null')
  await machine.files.write('~/site/index.html', '<h1>Hello from a Loaner machine</h1>\n')
  // A server never ends by itself, so it starts without waiting and without a timeout
  await machine.start('python3 -m http.server 8000', { cwd: '~/site', timeoutSeconds: 0 })
  await machine.ports.wait(8000)
  const inside = await machine.ports.fetch(8000, '/')
  const url = await machine.ports.share(8000)
  if (!keep) await machine.delete()
  return { machine, url, page: inside.body }
}

if (import.meta.main) {
  const loaner = loanerClient({ url: process.env.LOANER_URL ?? 'http://localhost:4400', key: process.env.LOANER_KEY })
  const { machine, url } = await shareAServer(loaner, { keep: true, runtime: process.env.RUNTIME === 'wasm' ? 'wasm' : 'container' })
  console.log(`open ${url} (it lasts until the machine is deleted: machine ${machine.id})`)
}
