/**
 * A machine that may reach only the hosts you name: here Debian's package mirror and nothing else. A refused
 * connection fails inside the machine, and `GET /api/v1/machines/{id}/network` lists each refusal with the change that
 * would allow it.
 *
 *   LOANER_URL=https://loaner.example.com LOANER_KEY=… node locked-down.ts      (RUNTIME=wasm for a wasm machine)
 */
import { loanerClient, type LoanerClient, type MachineOptions } from 'loaner-sdk'

export const lockedDown = async (loaner: LoanerClient, { runtime = 'container' }: Pick<MachineOptions, 'runtime'> = {}) => {
  const machine = await loaner.create({
    runtime,
    network: { mode: 'allowlist', allow: ['deb.debian.org'] },
  })
  try {
    const mirror = await machine.run('curl -sS -o /dev/null -w "%{http_code}" https://deb.debian.org/')
    const elsewhere = await machine.run('curl -sS -o /dev/null --max-time 10 https://example.com/')
    return { mirror: mirror.ok, elsewhere: elsewhere.ok }
  } finally {
    await machine.delete()
  }
}

if (import.meta.main) {
  const loaner = loanerClient({ url: process.env.LOANER_URL ?? 'http://localhost:4400', key: process.env.LOANER_KEY })
  const { mirror, elsewhere } = await lockedDown(loaner, { runtime: process.env.RUNTIME === 'wasm' ? 'wasm' : 'container' })
  console.log(`deb.debian.org: ${mirror ? 'reached' : 'refused'}, example.com: ${elsewhere ? 'reached' : 'refused'}`)
}
