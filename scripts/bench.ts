/**
 * Times what an agent does most, through the TypeScript SDK against a running Loaner: make a container machine, run a
 * command, write a file, and fork it several ways. Prints p50 and p95 per step as a Markdown table (docs/benchmarks.md
 * shows two runs). Everything it makes, it deletes.
 *
 *   LOANER_URL=http://localhost:4400 LOANER_KEY=… RUNS=20 FORKS=5 RUNTIME=container node scripts/bench.ts
 */
import { loanerClient } from 'loaner-sdk'

const loaner = loanerClient({ url: process.env.LOANER_URL ?? 'http://localhost:4400', key: process.env.LOANER_KEY })
const runs = Number(process.env.RUNS ?? 20)
const forks = Number(process.env.FORKS ?? 5)
const runtime = (process.env.RUNTIME ?? 'container') as 'container' | 'wasm'

const timed = async <T>(work: () => Promise<T>): Promise<[T, number]> => {
  const start = performance.now()
  const value = await work()
  return [value, performance.now() - start]
}
const percentile = (values: number[], share: number) =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(share * values.length))]!
const steps: Record<string, number[]> = { 'make a machine': [], 'run a command': [], 'write a file': [], [`fork ${forks} ways`]: [] }

// One untimed round first, so the engine's machine images are built and its caches warm
const warm = await loaner.create({ runtime })
await warm.run('true')
await warm.delete()

for (let run = 0; run < runs; run++) {
  const [machine, made] = await timed(() => loaner.create({ runtime }))
  const [, ran] = await timed(() => machine.run('echo ok'))
  const [, wrote] = await timed(() => machine.files.write('~/note.txt', 'x'.repeat(1024)))
  const [copies, forked] = await timed(() => machine.fork({ count: forks }))
  await Promise.all([machine, ...copies.map((copy) => copy.machine)].map((one) => one.delete()))
  steps['make a machine']!.push(made)
  steps['run a command']!.push(ran)
  steps['write a file']!.push(wrote)
  steps[`fork ${forks} ways`]!.push(forked)
  process.stderr.write(`run ${run + 1} of ${runs}\r`)
}

console.log(`| Step (${runtime}, ${runs} runs) | p50 | p95 |\n|---|---|---|`)
for (const [step, values] of Object.entries(steps))
  console.log(`| ${step} | ${Math.round(percentile(values, 0.5))} ms | ${Math.round(percentile(values, 0.95))} ms |`)
