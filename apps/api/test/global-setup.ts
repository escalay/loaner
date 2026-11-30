/**
 * Before any test file starts: each wasm distro's disk image fetched once into unkernel's cache. Test files run in
 * parallel processes, and two of them fetching the same image at once would change it under the other's snapshot.
 */
import { fetchDistro } from 'unkernel/node'
import { DISTROS } from '../src/drivers/unkernel/driver.js'

export default async () => {
  for (const distro of DISTROS) await fetchDistro(distro)
}
