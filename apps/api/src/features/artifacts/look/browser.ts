/**
 * A browser on a machine of its own, to open one page and say what went wrong. The machine may reach only that page and
 * the hosts a page may load from, and is gone afterwards.
 */
import { readFileSync } from 'node:fs'
import { ProblemError } from '../../../kit/index.js'
import { run, text, writeBytes } from '../../files/shell.js'
import type { MachinePool } from '../../machines/pool.js'
import { templateBuilder } from '../../templates/build.js'
import { ensureBuiltins } from '../../templates/builtin.js'
import type { TemplatesRepo } from '../../templates/repo.js'

const BROWSER_TEMPLATE = 'browser'
const SCRIPT = readFileSync(new URL('./open-page.mjs', import.meta.url))
const LIMIT_MS = 45_000
const ANSWER_MS = 50_000
const BUILD_MS = 15 * 60_000
export const PICTURES = ['desktop', 'phone'] as const
export type Picture = (typeof PICTURES)[number]

export interface PageToOpen {
  url: string
  /** Where the page's host is reached, when its name leads nowhere from a machine. */
  origin?: string
  /** A path that lets the browser in first, where the page is locked. */
  enter?: string
  /** How far down the pictures start, in pixels. */
  from?: number
}
export interface Seen {
  title: string
  problems: { kind: string; text: string }[]
  pictures: Record<Picture, Uint8Array>
  /** How tall the page is on each screen, in pixels; a picture shows 2,000 of them. */
  tall: Record<Picture, number>
}
export type Browse = (page: PageToOpen) => Promise<Seen>

export const machineBrowser = ({
  pool,
  templates,
  hosts,
}: {
  pool: MachinePool
  templates: TemplatesRepo
  /** The hosts a page may load from. */
  hosts: string[]
}): Browse => {
  let asking: Promise<void> | undefined
  /** The browser's template. The first look has it built, once: a server nobody looks on never pays for it. */
  const browser = async () => {
    if (pool.templateRuntime() !== 'container')
      throw new ProblemError('conflict', {
        detail:
          'This server runs no container machines, so it has no browser to look with. Open the page yourself if you can.',
      })
    const before = await templates.get(BROWSER_TEMPLATE)
    // A build a restart cut short still says "building": past this long it is started again
    const underway = before?.status === 'building' && Date.now() - Date.parse(before.createdAt) < BUILD_MS
    if (!underway)
      await (asking ??= ensureBuiltins({
        names: [BROWSER_TEMPLATE],
        repo: templates,
        runtime: 'container',
        build: templateBuilder({ repo: templates, machines: pool }),
      }).finally(() => (asking = undefined)))
    const template = await templates.get(BROWSER_TEMPLATE)
    if (template?.status === 'ready' && template.builtin) return template
    if (template && !template.builtin)
      throw new ProblemError('conflict', {
        detail: 'A template named "browser" was made here, so Loaner can’t build its own: delete that one first.',
      })
    const failed = before?.status === 'failed' ? ` The last build failed: ${before.error?.slice(-300)}` : ''
    throw new ProblemError('conflict', {
      detail: `The browser it looks with is being built, once for this server: try again in about two minutes.${failed}`,
    })
  }

  const look: Browse = async ({ url, origin, enter, from = 0 }) => {
    const template = await browser()
    const reach = new URL(origin ?? url)
    const machine = await pool.create({
      template: {
        name: BROWSER_TEMPLATE,
        source: template.dockerfile ? { dockerfile: template.dockerfile } : {},
        distro: template.distro ?? 'debian',
        runtime: 'container',
        version: template.readyAt ?? undefined,
      },
      labels: { for: 'look-at-artifact' },
      owner: null,
      memoryMiB: Math.min(1024, pool.limits.maxMemoryMiB),
      ttlMinutes: 5,
      network: {
        mode: 'allowlist',
        allow: [`${reach.hostname}:${reach.port || (reach.protocol === 'https:' ? 443 : 80)}`, ...hosts],
        deny: [],
      },
    })
    try {
      const guest = await pool.guestOf(machine.id)
      await writeBytes(guest, '/tmp/open-page.mjs', SCRIPT)
      const { stdout, stderr } = await run(guest, `timeout ${LIMIT_MS / 1000} node "$p"`, '/tmp/open-page.mjs', {
        input: JSON.stringify({ url, origin, enter, from }),
      })
      const last = text(stdout).trim().split('\n').at(-1) ?? ''
      const found = last.startsWith('{') ? (JSON.parse(last) as Partial<Seen> & { failed?: string }) : {}
      if (!found.problems)
        throw new ProblemError('upstream', {
          detail: `The page couldn't be opened: ${found.failed ?? (text(stderr).trim().slice(-300) || 'the browser took too long')}`,
        })
      const pictureOf = async (picture: Picture) => (await run(guest, 'cat -- "$p"', `/tmp/${picture}.png`)).stdout
      return {
        title: found.title ?? '',
        problems: found.problems,
        tall: found.tall ?? { desktop: 0, phone: 0 },
        pictures: { desktop: await pictureOf('desktop'), phone: await pictureOf('phone') },
      }
    } finally {
      await pool.stop(machine.id, 'requested', 'it looked at an artifact').catch(() => undefined)
    }
  }
  // Agents' clients give up after about a minute: a busy server says so before they do, and tidies up behind it
  return async (page) => {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new ProblemError('unavailable', {
              detail: 'The server is too busy to open a browser right now: try again in a minute.',
              headers: { 'retry-after': '60' },
            }),
          ),
        ANSWER_MS,
      )
    })
    const looking = look(page)
    looking.catch(() => undefined)
    return Promise.race([looking, late]).finally(() => clearTimeout(timer))
  }
}
