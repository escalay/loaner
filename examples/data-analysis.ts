/**
 * A Python data-analysis box, built once as a template (pandas and matplotlib installed), then one copy per question
 * asked of the same data, all at once: each answers with a table and writes a chart. On containers the template is
 * Python's own image; on wasm it is Debian with Debian's pandas, slower to build and to run, on any server.
 *
 *   LOANER_URL=https://loaner.example.com LOANER_KEY=… node data-analysis.ts      (RUNTIME=wasm for wasm machines)
 */
import { loanerClient, type LoanerClient, type MachineOptions } from 'loaner-sdk'

type Runtime = NonNullable<MachineOptions['runtime']>

const TEMPLATES = {
  container: {
    name: 'py-data',
    runtime: 'container',
    dockerfile: 'FROM python:3.13-slim\nRUN pip install --no-cache-dir pandas==3.1.1 matplotlib==3.11.2',
  },
  // A wasm machine's disk lives in its memory: pandas and matplotlib want room
  wasm: {
    name: 'py-data-wasm',
    runtime: 'wasm',
    memoryMiB: 3072,
    dockerfile:
      'FROM debian\nRUN apt-get update && apt-get install -y --no-install-recommends python3-pandas python3-matplotlib',
  },
} as const

/** A year of orders across three regions and four products: made here, so the example needs no download. */
const orders = () => {
  const rows = ['day,region,product,amount']
  const regions = ['north', 'south', 'west']
  const products = ['basic', 'plus', 'team', 'scale']
  for (let day = 0; day < 365; day++)
    for (let order = 0; order < 6; order++) {
      const date = new Date(Date.UTC(2026, 0, 1 + day)).toISOString().slice(0, 10)
      const seed = (day * 31 + order * 17) % 97
      rows.push(`${date},${regions[seed % 3]},${products[seed % 4]},${(20 + ((seed * 7) % 180)).toFixed(2)}`)
    }
  return rows.join('\n') + '\n'
}

const ANALYZE = `import sys
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

by = sys.argv[1]
orders = pd.read_csv("orders.csv", parse_dates=["day"])
if by == "month":
    orders["month"] = orders["day"].dt.strftime("%Y-%m")
table = orders.groupby(by)["amount"].agg(["count", "sum"]).round(0).sort_values("sum", ascending=False)
print(table.to_string())
table["sum"].plot(kind="bar", title=f"Revenue by {by}").get_figure().savefig(f"by-{by}.png", bbox_inches="tight")
`

/** The template, built the first time and reused after; one that failed to build is built again. */
export const ensureTemplate = async (
  loaner: LoanerClient,
  template: { name: string; dockerfile?: string; image?: string; runtime?: Runtime; memoryMiB?: number },
) => {
  const existing = (await loaner.templates.list()).find((one) => one.name === template.name)
  // Reused only when it was built from this same Dockerfile
  if (existing?.status === 'ready' && existing.dockerfile === template.dockerfile) return existing
  if (existing) await loaner.templates.delete(template.name)
  return loaner.templates.create(template)
}

export const dataAnalysis = async (loaner: LoanerClient, { runtime = 'container' }: { runtime?: Runtime } = {}) => {
  const template = TEMPLATES[runtime]
  await ensureTemplate(loaner, template)
  const machine = await loaner.create({ template: template.name })
  try {
    await machine.files.writeMany({ '~/work/orders.csv': orders(), '~/work/analyze.py': ANALYZE })
    // Three questions of the same data, each on its own copy, at the same time
    const questions = ['region', 'product', 'month']
    const copies = await machine.fork({ commands: questions.map((by) => `python3 analyze.py ${by}`), cwd: '~/work' })
    const answers = Object.fromEntries(questions.map((by, slot) => [by, copies[slot]?.result?.output ?? '']))
    const charts = await Promise.all(copies.map((copy) => copy.machine.files.list('~/work')))
    await Promise.all(copies.map((copy) => copy.machine.delete()))
    return { answers, charts: charts.flat().filter((file) => file.name.endsWith('.png')).map((file) => file.name) }
  } finally {
    await machine.delete()
  }
}

if (import.meta.main) {
  const loaner = loanerClient({ url: process.env.LOANER_URL ?? 'http://localhost:4400', key: process.env.LOANER_KEY })
  const { answers, charts } = await dataAnalysis(loaner, { runtime: process.env.RUNTIME === 'wasm' ? 'wasm' : 'container' })
  for (const [by, table] of Object.entries(answers)) console.log(`\nrevenue by ${by}\n${table}`)
  console.log('charts:', charts.join(', '))
}
