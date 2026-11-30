/**
 * Loads a Loaner the way agents use sandboxes for data work (an E2B-style code interpreter), through the TypeScript
 * SDK: AGENTS agents at once, each running sessions back to back for LEVEL_SECONDS, with THINK_MS of thinking (a
 * model's reply) between steps. A session (SESSION=analyst, or light: plain Python with csv and an SVG chart, which a
 * wasm machine builds in minutes) takes a machine from the analyst template (Python, pandas, DuckDB,
 * matplotlib), uploads a ROWS-row orders dataset, writes an analysis (DuckDB SQL, pandas, a chart, an HTML report),
 * runs it, reads the report, edits the script to ask one more question and runs it again, serves the report and
 * fetches the page and its chart, sometimes (one in FORK_EVERY) forks into 3 copies that slice the data three ways,
 * and hands everything back. Levels rise until the first sign of strain: an interactive step's p95 above
 * STEP_P95_MS, the analysis's above ANALYSIS_P95_MS, a create's above CREATE_P95_MS, more than 1% of steps failing,
 * or the watchdog's STOP_FILE. Prints a Markdown table per level and writes everything to OUT as JSON.
 *
 *   LOANER_URL=… LOANER_KEY=… RUNTIME=container AGENTS=5,10,20,40 node scripts/stress-agents.ts
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { loanerClient, type MachineOptions } from 'loaner-sdk'

type Machine = Awaited<ReturnType<ReturnType<typeof loanerClient>['create']>>
const env = (name: string, fallback: string) => process.env[name] ?? fallback
const loaner = loanerClient({ url: env('LOANER_URL', 'http://localhost:4400'), key: process.env.LOANER_KEY })
const runtime = env('RUNTIME', 'container') as NonNullable<MachineOptions['runtime']>
const LEVELS = env('AGENTS', '5,10,20,40,60,80').split(',').map(Number)
const LEVEL_SECONDS = Number(env('LEVEL_SECONDS', '90'))
const [THINK_MIN, THINK_MAX] = env('THINK_MS', '1000-4000').split('-').map(Number) as [number, number]
const FORK_EVERY = Number(env('FORK_EVERY', '4'))
const STEP_P95_MS = Number(env('STEP_P95_MS', '10000'))
const CREATE_P95_MS = Number(env('CREATE_P95_MS', '15000'))
const ANALYSIS_P95_MS = Number(env('ANALYSIS_P95_MS', '60000'))
const STOP_FILE = env('STOP_FILE', '/tmp/stress/stop')
const OUT = env('OUT', `stress-agents-${runtime}.json`)

const ROWS = Number(env('ROWS', '50000'))
/** analyst: pandas, DuckDB and matplotlib; light: plain Python (csv, a hand-drawn SVG chart), for wasm machines */
const SESSION = env('SESSION', 'analyst') as 'analyst' | 'light'
const TEMPLATE_MINUTES = Number(env('TEMPLATE_MINUTES', '40'))
const LIGHT =
  runtime === 'wasm'
    ? {
        name: 'light-wasm',
        runtime: 'wasm' as const,
        memoryMiB: 512,
        dockerfile: 'FROM debian\nRUN apt-get update && apt-get install -y --no-install-recommends python3',
      }
    : { name: 'light', dockerfile: 'FROM python:3.13-slim' }
const ANALYST =
  runtime === 'wasm'
    ? {
        name: 'analyst-wasm',
        runtime: 'wasm' as const,
        memoryMiB: 2048,
        dockerfile:
          'FROM debian\nRUN apt-get update && apt-get install -y --no-install-recommends python3-pandas python3-matplotlib python3-pip\nRUN pip install --break-system-packages --no-cache-dir duckdb',
      }
    : {
        name: 'analyst',
        dockerfile: 'FROM python:3.13-slim\nRUN pip install --no-cache-dir pandas matplotlib duckdb',
      }
const TEMPLATE = SESSION === 'light' ? LIGHT : ANALYST
/** A year of orders: date, region, product, customer, quantity, amount. */
const ORDERS = (() => {
  const regions = ['north', 'south', 'east', 'west', 'central']
  const products = ['basic', 'plus', 'team', 'scale', 'enterprise']
  const lines = ['date,region,product,customer,quantity,amount']
  for (let i = 0; i < ROWS; i++) {
    const day = new Date(Date.UTC(2026, 0, 1 + (i % 365))).toISOString().slice(0, 10)
    const product = products[(i * 7) % 5]!
    const quantity = 1 + ((i * 13) % 9)
    lines.push(`${day},${regions[(i * 3) % 5]},${product},c${(i * 31) % 4000},${quantity},${(quantity * (19 + products.indexOf(product) * 30) * (0.8 + ((i * 17) % 40) / 100)).toFixed(2)}`)
  }
  return `${lines.join('\n')}\n`
})()
/** The analysis an agent writes: DuckDB SQL, pandas, a chart and an HTML report. */
const ANALYSIS = `import sys, json
import duckdb, pandas as pd, matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

by = sys.argv[1] if len(sys.argv) > 1 else 'region'
con = duckdb.connect()
con.sql("create table orders as select * from read_csv_auto('orders.csv')")
summary = con.sql(f"select {by}, count(*) as orders, round(sum(amount), 2) as revenue, round(avg(amount), 2) as average from orders group by 1 order by revenue desc").df()
monthly = con.sql("select strftime(date, '%Y-%m') as month, round(sum(amount), 2) as revenue from orders group by 1 order by 1").df()
df = pd.read_csv('orders.csv', parse_dates=['date'])
mix = pd.pivot_table(df, index='region', columns='product', values='amount', aggfunc='sum').round(0)

fig, (left, right) = plt.subplots(1, 2, figsize=(11, 4))
left.plot(monthly['month'], monthly['revenue'], marker='o'); left.set_title('Revenue by month'); left.tick_params(axis='x', rotation=60)
right.bar(summary[by].astype(str), summary['revenue']); right.set_title(f'Revenue by {by}')
fig.tight_layout(); fig.savefig(f'chart-{by}.png', dpi=80)

with open('index.html', 'w') as f:
    f.write(f"<!doctype html><title>Orders report</title><h1>Orders report</h1><h2>By {by}</h2>{summary.to_html(index=False)}"
            f"<h2>Region and product</h2>{mix.to_html()}<img src='chart-{by}.png' alt='Revenue charts'>")
print(json.dumps({'by': by, 'groups': len(summary), 'months': len(monthly), 'revenue': float(summary['revenue'].sum())}))
`
const MORE = `
top = con.sql("select customer, round(sum(amount), 2) as revenue from orders group by 1 order by 2 desc limit 10").df()
with open('index.html', 'a') as f:
    f.write(f"<h2>Top customers</h2>{top.to_html(index=False)}")
print(json.dumps({'top_customer': top.iloc[0]['customer']}))
`
/** The same report in plain Python: grouping with csv, a bar chart drawn as SVG. */
const ANALYSIS_LIGHT = `import csv, json, sys, collections
by = sys.argv[1] if len(sys.argv) > 1 else 'region'
totals = collections.defaultdict(lambda: [0, 0.0])
months = collections.defaultdict(float)
with open('orders.csv') as f:
    for row in csv.DictReader(f):
        t = totals[row[by]]; t[0] += 1; t[1] += float(row['amount'])
        months[row['date'][:7]] += float(row['amount'])
rows = sorted(totals.items(), key=lambda kv: -kv[1][1])[:20]
top = max(v for _, (_, v) in rows) if rows else 1
bars = ''.join(f"<rect x='0' y='{i * 22}' width='{v / top * 400:.0f}' height='18' fill='#2f6b4a'/><text x='{v / top * 400 + 6:.0f}' y='{i * 22 + 14}' font-size='12'>{k} {v:,.0f}</text>" for i, (k, (_, v)) in enumerate(rows))
with open(f'chart-{by}.svg', 'w') as f:
    f.write(f"<svg xmlns='http://www.w3.org/2000/svg' width='560' height='{len(rows) * 22}'>{bars}</svg>")
table = ''.join(f"<tr><td>{k}</td><td>{n}</td><td>{v:,.2f}</td></tr>" for k, (n, v) in rows)
monthly = ''.join(f"<tr><td>{m}</td><td>{v:,.2f}</td></tr>" for m, v in sorted(months.items()))
with open('index.html', 'w') as f:
    f.write(f"<!doctype html><title>Orders report</title><h1>Orders report</h1><h2>By {by}</h2><table>{table}</table><h2>By month</h2><table>{monthly}</table><img src='chart-{by}.svg' alt='Revenue chart'>")
print(json.dumps({'by': by, 'groups': len(totals), 'months': len(months)}))
`
const MORE_LIGHT = `
customers = collections.Counter()
with open('orders.csv') as f:
    for row in csv.DictReader(f):
        customers[row['customer']] += float(row['amount'])
with open('index.html', 'a') as f:
    f.write('<h2>Top customers</h2><table>' + ''.join(f'<tr><td>{c}</td><td>{v:,.2f}</td></tr>' for c, v in customers.most_common(10)) + '</table>')
`
const SCRIPT = SESSION === 'light' ? ANALYSIS_LIGHT : ANALYSIS
const SCRIPT_MORE = SESSION === 'light' ? MORE_LIGHT : MORE
const CHART = SESSION === 'light' ? '/chart-region.svg' : '/chart-region.png'
const SLICES = ['product', 'region', 'customer']

const percentile = (values: number[], share: number) =>
  values.length ? [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(share * values.length))]! : 0
const think = () => new Promise((done) => setTimeout(done, THINK_MIN + Math.random() * (THINK_MAX - THINK_MIN)))
const watchdog = () => (existsSync(STOP_FILE) ? `watchdog: ${readFileSync(STOP_FILE, 'utf8').trim()}` : null)
const log = (text: string) => process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${text}\n`)

type Level = { agents: number; sessions: number; steps: Record<string, number[]>; failures: string[] }
const step = async <T>(level: Level, name: string, work: () => Promise<T>) => {
  const start = performance.now()
  try {
    return await work()
  } catch (error) {
    level.failures.push(`${name}: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`)
    throw error
  } finally {
    ;(level.steps[name] ??= []).push(performance.now() - start)
  }
}
const ok = (result: { ok: boolean; output: string }, what: string) => {
  if (!result.ok) throw new Error(`${what} failed: ${result.output.slice(-160)}`)
  return result
}

const session = async (level: Level, agent: number) => {
  let machine: Machine | undefined
  try {
    machine = await step(level, 'create', () => loaner.create({ template: TEMPLATE.name, labels: { by: 'stress-agents' } }))
    const one = machine
    await think()
    await step(level, 'upload dataset', () => one.files.write('~/work/orders.csv', ORDERS))
    await step(level, 'write script', () => one.files.write('~/work/analysis.py', SCRIPT))
    await think()
    ok(await step(level, 'run analysis', () => one.run('python3 analysis.py region', { cwd: '~/work', timeoutSeconds: 300 })), 'the analysis')
    await think()
    const report = await step(level, 'read report', () => one.files.read('~/work/index.html'))
    if (!report.includes('Orders report')) throw new Error('the report is missing its title')
    await think()
    await step(level, 'edit script', () => one.files.edit('~/work/analysis.py', [{ oldText: "print(json.dumps({'by': by", newText: `${SCRIPT_MORE.trim()}\nprint(json.dumps({'by': by` }]))
    ok(await step(level, 'run analysis', () => one.run('python3 analysis.py region', { cwd: '~/work', timeoutSeconds: 300 })), 'the second analysis')
    await think()
    await step(level, 'start server', () => one.start('python3 -m http.server 8000', { cwd: '~/work', timeoutSeconds: 0 }))
    await step(level, 'wait for port', () => one.ports.wait(8000, { seconds: 30 }))
    const page = await step(level, 'fetch report', () => one.ports.fetch(8000, '/index.html'))
    if (page.status !== 200 || !String(page.body).includes('Top customers')) throw new Error(`the report answered ${page.status}`)
    const chart = await step(level, 'fetch chart', () => one.ports.fetch(8000, CHART))
    if (chart.status !== 200) throw new Error(`the chart answered ${chart.status}`)
    if (agent % FORK_EVERY === level.sessions % FORK_EVERY) {
      await think()
      const copies = await step(level, 'fork 3 ways', () =>
        one.fork({ cwd: '~/work', commands: SLICES.map((by) => `python3 analysis.py ${by}`) }),
      )
      await Promise.all(copies.map((copy) => copy.machine?.delete().catch(() => undefined)))
      if (copies.some((copy) => !copy.result?.ok)) throw new Error('a sliced analysis failed in a fork')
    }
    level.sessions++
  } catch {
    // Counted in failures by step(); the next session starts fresh
  } finally {
    if (machine) await step(level, 'delete', () => machine!.delete()).catch(() => undefined)
  }
}

// The template, built once before any level (a build is not what an agent waits for)
const existing = (await loaner.templates.list()).find((one) => one.name === TEMPLATE.name)
if (existing?.status !== 'ready') {
  if (existing) await loaner.templates.delete(TEMPLATE.name)
  log(`building template ${TEMPLATE.name}`)
  // A long build can outlast one connection: on an error, look at the template until it is ready, failed or too slow
  await loaner.templates.create(TEMPLATE).catch(() => undefined)
  for (const start = Date.now(); ; ) {
    const card = (await loaner.templates.list().catch(() => [])).find((one) => one.name === TEMPLATE.name)
    if (card?.status === 'ready') break
    if (card?.status === 'failed') throw new Error(`template ${TEMPLATE.name} failed: ${card.error}`)
    if (Date.now() - start > TEMPLATE_MINUTES * 60_000) throw new Error(`template ${TEMPLATE.name} still building after ${TEMPLATE_MINUTES} minutes`)
    await new Promise((done) => setTimeout(done, 10_000))
  }
  log(`template ${TEMPLATE.name} ready`)
}
const warm = await loaner.create({ template: TEMPLATE.name })
await warm.delete()

const levels: Level[] = []
let stopped = 'ran every level'
for (const agents of LEVELS) {
  const level: Level = { agents, sessions: 0, steps: {}, failures: [] }
  levels.push(level)
  const deadline = Date.now() + LEVEL_SECONDS * 1000
  const loops = Array.from({ length: agents }, async (_, agent) => {
    await new Promise((done) => setTimeout(done, Math.random() * 3000))
    while (Date.now() < deadline && !watchdog()) await session(level, agent)
  })
  await Promise.all(loops)
  const total = Object.values(level.steps).reduce((sum, values) => sum + values.length, 0)
  const interactive = Object.entries(level.steps).filter(([name]) => !['create', 'run analysis', 'fork 3 ways', 'delete'].includes(name))
  const analysisP95 = percentile(level.steps['run analysis'] ?? [], 0.95)
  const worst = interactive.map(([name, values]) => [name, percentile(values, 0.95)] as const).sort((a, b) => b[1] - a[1])[0]
  const createP95 = percentile(level.steps.create ?? [], 0.95)
  log(
    `${agents} agents: ${level.sessions} sessions, ${level.failures.length} of ${total} steps failed, create p95 ${Math.round(createP95)} ms, slowest step p95 ${worst?.[0]} ${Math.round(worst?.[1] ?? 0)} ms`,
  )
  writeFileSync(OUT, JSON.stringify({ runtime, template: TEMPLATE.name, think: [THINK_MIN, THINK_MAX], levels, stopped }, null, 2))
  const why =
    watchdog() ??
    (level.failures.length > total / 100
      ? `${level.failures.length} of ${total} steps failed (first: ${level.failures[0]})`
      : createP95 > CREATE_P95_MS
        ? `create p95 ${Math.round(createP95)} ms`
        : analysisP95 > ANALYSIS_P95_MS
          ? `run analysis p95 ${Math.round(analysisP95)} ms`
        : worst && worst[1] > STEP_P95_MS
          ? `${worst[0]} p95 ${Math.round(worst[1])} ms`
          : null)
  if (why) {
    stopped = `${agents} agents: ${why}`
    break
  }
}
writeFileSync(OUT, JSON.stringify({ runtime, template: TEMPLATE.name, think: [THINK_MIN, THINK_MAX], levels, stopped }, null, 2))

const names = ['create', 'upload dataset', 'write script', 'run analysis', 'read report', 'edit script', 'start server', 'wait for port', 'fetch report', 'fetch chart', 'fork 3 ways', 'delete']
const s = (ms: number) => (ms ? `${(ms / 1000).toFixed(1)} s` : '-')
console.log(`\n### ${runtime}: agents at once (stopped: ${stopped})\n`)
console.log(`| Step (p50 / p95) | ${levels.map((level) => `${level.agents} agents`).join(' | ')} |`)
console.log(`|---|${levels.map(() => '---').join('|')}|`)
console.log(`| sessions done | ${levels.map((level) => level.sessions).join(' | ')} |`)
console.log(`| steps failed | ${levels.map((level) => level.failures.length).join(' | ')} |`)
for (const name of names)
  console.log(
    `| ${name} | ${levels.map((level) => { const v = level.steps[name] ?? []; return v.length ? `${s(percentile(v, 0.5))} / ${s(percentile(v, 0.95))}` : '-' }).join(' | ')} |`,
  )
