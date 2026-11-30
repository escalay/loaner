/**
 * Finds how far one Loaner goes on its box before it strains, through the TypeScript SDK, in three ramps:
 *   - idle: machines made STEP at a time and kept, until a create fails or its p95 passes P95_MS
 *   - busy: the same job (hash 50 MB, write 50 MB with fsync) on 1, 2, 4… of those machines at once, until the job's
 *     p95 passes BUSY_P95_MS or one fails
 *   - burst: BURSTS machines asked for at once, then a fork into FORKS copies (10 at most), each timed and deleted after
 * PHASES picks which run (default idle,busy,burst).
 * It stops at the first sign of strain, and also when the file STOP_FILE appears (a watchdog on the host writes it
 * when memory pressure shows or a neighbour slows down; its text is the reason). Prints a Markdown table per ramp and
 * writes everything to OUT as JSON. Everything it makes, it deletes.
 *
 *   LOANER_URL=… LOANER_KEY=… RUNTIME=container STEP=10 MAX=200 node scripts/stress.ts
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { loanerClient, type MachineOptions } from 'loaner-sdk'

type Machine = Awaited<ReturnType<ReturnType<typeof loanerClient>['create']>>
const env = (name: string, fallback: string) => process.env[name] ?? fallback
const loaner = loanerClient({ url: env('LOANER_URL', 'http://localhost:4400'), key: process.env.LOANER_KEY })
const runtime = env('RUNTIME', 'container') as NonNullable<MachineOptions['runtime']>
const STEP = Number(env('STEP', '10'))
const MAX = Number(env('MAX', '200'))
const P95_MS = Number(env('P95_MS', '5000'))
const BUSY_P95_MS = Number(env('BUSY_P95_MS', '120000'))
const PHASES = env('PHASES', 'idle,busy,burst').split(',')
const BURSTS = PHASES.includes('burst') ? env('BURSTS', '10,20,40').split(',').map(Number) : []
const FORKS = PHASES.includes('burst') ? env('FORKS', '5,10').split(',').map(Number) : []
const STOP_FILE = env('STOP_FILE', '/tmp/stress/stop')
const OUT = env('OUT', `stress-${runtime}.json`)
const JOB = 'head -c 50M /dev/urandom | sha256sum >/dev/null && dd if=/dev/zero of=$HOME/load bs=1M count=50 conv=fsync status=none && rm $HOME/load'

const percentile = (values: number[], share: number) =>
  values.length ? [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(share * values.length))]! : 0
const timed = async <T>(work: () => Promise<T>) => {
  const start = performance.now()
  try {
    return { value: await work(), ms: performance.now() - start }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error), ms: performance.now() - start }
  }
}
const watchdog = () => (existsSync(STOP_FILE) ? `watchdog: ${readFileSync(STOP_FILE, 'utf8').trim()}` : null)
const log = (text: string) => process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${text}\n`)
const results: Record<string, unknown> = { runtime, started: new Date().toISOString() }
const save = () => writeFileSync(OUT, JSON.stringify(results, null, 2))

const held: Machine[] = []
const makeMany = async (count: number) => {
  const tries = await Promise.all(Array.from({ length: count }, () => timed(() => loaner.create({ runtime }))))
  const made = tries.flatMap((one) => ('value' in one ? [one.value] : []))
  const failed = tries.flatMap((one) => ('error' in one ? [one.error] : []))
  return { made, failed, ms: tries.map((one) => one.ms) }
}
const deleteAll = async (machines: Machine[]) => {
  for (let at = 0; at < machines.length; at += 10)
    await Promise.all(machines.slice(at, at + 10).map((one) => one.delete().catch(() => undefined)))
}

// One untimed machine first, so the engine's machine images are built and a cold start doesn't read as strain
const warm = await loaner.create({ runtime })
await warm.run('true')
await warm.delete()

// Idle: machines made STEP at a time and kept
const idle: { machines: number; p50: number; p95: number; failed: number }[] = []
let stoppedIdle = PHASES.includes('idle') ? 'reached MAX' : 'skipped'
while (PHASES.includes('idle') && held.length < MAX) {
  const step = await makeMany(Math.min(STEP, MAX - held.length))
  held.push(...step.made)
  const row = { machines: held.length, p50: percentile(step.ms, 0.5), p95: percentile(step.ms, 0.95), failed: step.failed.length }
  idle.push(row)
  log(`idle ${row.machines} machines, create p50 ${Math.round(row.p50)} ms p95 ${Math.round(row.p95)} ms, ${row.failed} failed`)
  const why = step.failed.length ? `a create failed: ${step.failed[0]}` : row.p95 > P95_MS ? `create p95 ${Math.round(row.p95)} ms` : watchdog()
  if (why) {
    stoppedIdle = why
    break
  }
}
results.idle = { rows: idle, stopped: stoppedIdle }
save()

// Busy: the job on 1, 2, 4… of the held machines at once
const busy: { running: number; p50: number; p95: number; failed: number }[] = []
let stoppedBusy = PHASES.includes('busy') ? 'ran on every held machine' : 'skipped'
for (let running = 1; PHASES.includes('busy') && running <= held.length; running = running * 2 > held.length && running < held.length ? held.length : running * 2) {
  const tries = await Promise.all(held.slice(0, running).map((one) => timed(() => one.run(JOB, { timeoutSeconds: 600 }))))
  const failed = tries.filter((one) => 'error' in one || !one.value.ok)
  const ms = tries.map((one) => one.ms)
  const row = { running, p50: percentile(ms, 0.5), p95: percentile(ms, 0.95), failed: failed.length }
  busy.push(row)
  log(`busy ${running} at once, job p50 ${Math.round(row.p50)} ms p95 ${Math.round(row.p95)} ms, ${row.failed} failed`)
  const why = failed.length ? `${failed.length} jobs failed` : row.p95 > BUSY_P95_MS ? `job p95 ${Math.round(row.p95)} ms` : watchdog()
  if (why) {
    stoppedBusy = why
    break
  }
  if (running === held.length) break
}
results.busy = { rows: busy, stopped: stoppedBusy }
save()
await deleteAll(held.splice(0))

// Bursts: many creates at once, then forks of one machine
const bursts: { kind: string; size: number; p50: number; p95: number; failed: number }[] = []
let stoppedBurst = PHASES.includes('burst') ? 'ran every burst' : 'skipped'
for (const size of BURSTS) {
  const why = watchdog()
  if (why) {
    stoppedBurst = why
    break
  }
  const step = await makeMany(size)
  bursts.push({ kind: 'create', size, p50: percentile(step.ms, 0.5), p95: percentile(step.ms, 0.95), failed: step.failed.length })
  log(`burst of ${size} creates: p95 ${Math.round(percentile(step.ms, 0.95))} ms, ${step.failed.length} failed`)
  await deleteAll(step.made)
  if (step.failed.length) {
    stoppedBurst = `a create in a burst of ${size} failed: ${step.failed[0]}`
    break
  }
}
const source = FORKS.length ? await loaner.create({ runtime }) : null
for (const count of FORKS) {
  const why = watchdog()
  if (why) {
    stoppedBurst = why
    break
  }
  const fork = await timed(() => source!.fork({ count }))
  const copies = 'value' in fork ? fork.value : []
  const failed = 'error' in fork ? count : copies.filter((copy) => !copy.machine).length
  bursts.push({ kind: 'fork', size: count, p50: fork.ms, p95: fork.ms, failed })
  log(`fork into ${count}: ${Math.round(fork.ms)} ms, ${failed} failed${'error' in fork ? `: ${fork.error}` : ''}`)
  await deleteAll(copies.flatMap((copy) => (copy.machine ? [copy.machine] : [])))
  if (failed) {
    stoppedBurst = `a fork into ${count} failed`
    break
  }
}
await source?.delete().catch(() => undefined)
results.bursts = { rows: bursts, stopped: stoppedBurst }
results.finished = new Date().toISOString()
save()

const ms = (value: number) => `${(value / 1000).toFixed(1)} s`
console.log(`\n### ${runtime}: idle machines (stopped: ${stoppedIdle})\n\n| Machines | Create p50 | Create p95 | Failed |\n|---|---|---|---|`)
for (const row of idle) console.log(`| ${row.machines} | ${ms(row.p50)} | ${ms(row.p95)} | ${row.failed} |`)
console.log(`\n### ${runtime}: busy machines (stopped: ${stoppedBusy})\n\n| At once | Job p50 | Job p95 | Failed |\n|---|---|---|---|`)
for (const row of busy) console.log(`| ${row.running} | ${ms(row.p50)} | ${ms(row.p95)} | ${row.failed} |`)
console.log(`\n### ${runtime}: bursts (stopped: ${stoppedBurst})\n\n| What | Size | p50 | p95 | Failed |\n|---|---|---|---|---|`)
for (const row of bursts) console.log(`| ${row.kind} | ${row.size} | ${ms(row.p50)} | ${ms(row.p95)} | ${row.failed} |`)
