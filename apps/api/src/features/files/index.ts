/** Files: read (with line numbers), edit, search, write one or many, list, and move whole folders as tar archives. */
import type { Feature } from '../index.js'
import { filesHandlers } from './handlers.js'
import { routes, TAG } from './routes.js'
import { filesTools } from './tools.js'

export const feature: Feature = {
  name: 'files',
  tag: {
    name: TAG,
    description: 'A machine’s files: read, edit, search, write and list them, or move a folder as an archive.',
  },
  migrations: [],
  register: async (app, { parts }) => {
    const handle = filesHandlers(parts.machines, parts.access)
    app.openapi(routes.read, handle.read)
    app.openapi(routes.write, handle.write)
    app.openapi(routes.edit, handle.edit)
    app.openapi(routes.search, handle.search)
    app.openapi(routes.batch, handle.batch)
    app.openapi(routes.putArchive, handle.putArchive)
    app.openapi(routes.getArchive, handle.getArchive)
    app.openapi(routes.copy, handle.copy)
    app.openapi(routes.dir, handle.dir)
  },
  tools: filesTools,
  samples: async (request) => {
    const { id: machine } = (await (
      await request('/api/v1/machines', {
        method: 'POST',
        body: JSON.stringify({ name: 'files sample', memoryMiB: 256 }),
      })
    ).json()) as { id: string }
    await request(`/api/v1/machines/${machine}/files?path=${encodeURIComponent('~/hello.txt')}`, {
      method: 'PUT',
      body: JSON.stringify({ content: 'hello\nworld\n' }),
    })
    return {
      read_file: { machine, path: '~/hello.txt' },
      edit_file: { machine, path: '~/hello.txt', oldText: 'world', newText: 'there' },
      search_files: { machine, pattern: 'hello' },
      write_file: { machine, path: '~/notes/a.txt', content: 'a note\n' },
      write_files: { machine, files: [{ path: '~/many/one.txt', content: '1\n' }] },
      list_dir: { machine },
      copy_files: { machine, from: machine, path: '~/hello.txt', dest: '~/copied/hello.txt' },
    }
  },
}
