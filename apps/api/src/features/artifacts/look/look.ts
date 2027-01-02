/**
 * Looking at an artifact the way a visitor would: what went wrong (script errors, blocked or missing files, a page wider
 * than a phone), and a picture on a desktop and on a phone in dark, kept for an hour.
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomLetters } from '../../../kit/index.js'
import { PICTURES, type Browse, type PageToOpen, type Picture, type Seen } from './browser.js'

const KEPT_MS = 60 * 60_000

/** `id` is what the pictures are kept under. */
export type Looked = Omit<Seen, 'pictures'> & { id: string }

/** `dir` is where the pictures are kept. */
export const createLook = ({ browse, dir }: { browse: Browse; dir: string }) => {
  const kept = new Map<string, number>()
  // Pictures from before a restart are asked for by no one
  const emptied = rm(dir, { recursive: true, force: true })
  const sweep = async () => {
    for (const [id, until] of kept)
      if (until < Date.now()) {
        kept.delete(id)
        await rm(join(dir, id), { recursive: true, force: true })
      }
  }

  return {
    open: async (page: PageToOpen): Promise<Looked> => {
      await emptied
      await sweep()
      const { title, problems, pictures, tall } = await browse(page)
      const id = randomLetters(32).toLowerCase()
      await mkdir(join(dir, id), { recursive: true })
      for (const picture of PICTURES) await writeFile(join(dir, id, `${picture}.png`), pictures[picture])
      kept.set(id, Date.now() + KEPT_MS)
      return { id, title, problems, tall }
    },
    picture: async (id: string, picture: Picture) =>
      (kept.get(id) ?? 0) > Date.now() ? readFile(join(dir, id, `${picture}.png`)).catch(() => undefined) : undefined,
  }
}
export type Look = ReturnType<typeof createLook>
