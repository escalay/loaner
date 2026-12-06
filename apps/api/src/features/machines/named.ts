/** A machine's routes take the name of a running machine as well as its id: the request goes on as if it named the id. */
import { PATH } from './routes.js'

/** Set on a request whose name was swapped for an id, so a 404 can say the name it was given and not the id. */
export const NAMED_HEADER = 'loaner-machine-name'

const UNDER = new RegExp(`^${PATH}/([^/]+)(/.*)?$`)

export const machineByName =
  (named: (name: string) => Promise<{ id: string } | undefined>) =>
  async (request: Request): Promise<Request> => {
    const url = new URL(request.url)
    const headers = new Headers(request.headers)
    headers.delete(NAMED_HEADER)
    const match = UNDER.exec(url.pathname)
    const ref = match?.[1] ? decodeURIComponent(match[1]) : undefined
    const row = ref && !ref.startsWith('mch_') ? await named(ref) : undefined
    if (!row) return request.headers.has(NAMED_HEADER) ? new Request(request, { headers }) : request
    url.pathname = `${PATH}/${row.id}${match?.[2] ?? ''}`
    headers.set(NAMED_HEADER, ref!)
    return new Request(url, {
      method: request.method,
      headers,
      body: request.body,
      signal: request.signal,
      duplex: 'half',
    } as RequestInit)
  }
