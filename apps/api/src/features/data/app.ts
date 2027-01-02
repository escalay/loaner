/**
 * The data calls of a deployed app's server: the same as a page's, at the API's own host, let in by the token its
 * deploy put in LOANER_DATA_TOKEN. The token opens that app's database and nothing else.
 */
import { createHash, randomBytes } from 'node:crypto'
import { ProblemError, type Db } from '../../kit/index.js'
import { deploymentsRepo } from '../deployments/repo.js'
import { refused, type DataEndpoint } from './endpoint.js'

export const APP_DATA = '/api/app-data'
export const hashOfToken = (token: string) => createHash('sha256').update(token).digest('hex')

/** What a deploy with `data: true` adds to the app's environment, and the hash its row keeps. */
export const appDataAccess = (origin: string) => {
  const token = `ldt_${randomBytes(24).toString('hex')}`
  return { hash: hashOfToken(token), env: { LOANER_DATA_URL: `${origin}${APP_DATA}`, LOANER_DATA_TOKEN: token } }
}

export const appDataServer =
  ({ db, data, isOn }: { db: Db; data: DataEndpoint; isOn: () => Promise<boolean> }) =>
  async (request: Request): Promise<Response | undefined> => {
    const { pathname } = new URL(request.url)
    if (!pathname.startsWith(`${APP_DATA}/`) || !(await isOn())) return undefined
    const token = /^Bearer (ldt_[a-f0-9]{48})$/.exec(request.headers.get('authorization') ?? '')?.[1]
    const appOf = async () => (token ? deploymentsRepo(db).byDataToken(hashOfToken(token)) : undefined)
    const app = await appOf()
    if (!app)
      return refused(
        new ProblemError('unauthorized', {
          detail: 'Send the app’s LOANER_DATA_TOKEN as a bearer token. Deploying with data: true sets it.',
        }),
      )
    try {
      const answered = await data(request, pathname.slice(APP_DATA.length + 1), {
        name: app.name,
        // Its server decides who may do what, so it may do everything in its own database
        readerOf: async () => ({ viewer: { id: null, level: (await appOf()) ? 'admin' : 'view' }, rules: [] }),
      })
      return (
        answered ?? refused(new ProblemError('not_found', { detail: 'The calls are read, write, acquire and live.' }))
      )
    } catch (error) {
      return refused(error)
    }
  }
