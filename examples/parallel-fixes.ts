/**
 * Try several fixes for one bug at once, each on its own copy of the machine, and find the one whose check passes.
 *
 *   LOANER_URL=https://loaner.example.com LOANER_KEY=… node parallel-fixes.ts      (RUNTIME=wasm for a wasm machine)
 */
import { loanerClient, type LoanerClient, type MachineOptions } from 'loaner-sdk'

/** Each candidate fix, as the sed command that applies it. */
const FIXES = { plus: 's/-/+/', times: 's/-/*/', swapped: 's/$1 - $2/$2 - $1/' }

export const parallelFixes = async (loaner: LoanerClient, { runtime = 'container' }: Pick<MachineOptions, 'runtime'> = {}) => {
  const machine = await loaner.create({ runtime })
  try {
    await machine.files.write('~/calc.sh', 'echo $(( $1 - $2 ))\n') // the bug: it should add
    const copies = await machine.fork({
      commands: Object.values(FIXES).map((fix) => `sed -i '${fix}' ~/calc.sh && test "$(sh ~/calc.sh 2 3)" = 5`),
    })
    await Promise.all(copies.map((copy) => copy.machine.delete()))
    return Object.keys(FIXES).filter((_, slot) => copies[slot]?.result?.ok)
  } finally {
    await machine.delete()
  }
}

if (import.meta.main) {
  const loaner = loanerClient({ url: process.env.LOANER_URL ?? 'http://localhost:4400', key: process.env.LOANER_KEY })
  console.log('fixes that pass:', await parallelFixes(loaner, { runtime: process.env.RUNTIME === 'wasm' ? 'wasm' : 'container' }))
}
