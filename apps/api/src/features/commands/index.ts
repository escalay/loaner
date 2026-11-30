/** Commands: run shell commands on machines, follow the long ones, read their output, answer prompts, stop them. */
import { migrate } from '../../kit/index.js'
import type { Feature } from '../index.js'
import { commandsHandlers } from './handlers.js'
import { commandsRepo } from './repo.js'
import { routes, TAG } from './routes.js'
import { COMMANDS_MIGRATIONS } from './schema.js'
import { commandsTools } from './tools.js'

export const feature: Feature = {
  name: 'commands',
  tag: {
    name: TAG,
    description:
      'Shell commands on a machine: run them, follow long ones by status and output offset, answer prompts, stop them.',
  },
  migrations: COMMANDS_MIGRATIONS,
  register: async (app, { db, parts }) => {
    await migrate(db, 'commands', COMMANDS_MIGRATIONS)
    await parts.commands.recover()
    const handle = commandsHandlers(commandsRepo(db), parts.commands, parts.machines, parts.access)
    app.openapi(routes.start, handle.start)
    app.openapi(routes.script, handle.script)
    app.openapi(routes.get, handle.get)
    app.openapi(routes.list, handle.list)
    app.openapi(routes.output, handle.output)
    app.openapi(routes.input, handle.input)
    app.openapi(routes.signal, handle.signal)
  },
  tools: commandsTools,
  samples: async (request) => {
    const { id: machine } = (await (
      await request('/api/v1/machines', {
        method: 'POST',
        body: JSON.stringify({ name: 'commands sample', memoryMiB: 256 }),
      })
    ).json()) as { id: string }
    const run = async (body: object) =>
      (
        (await (
          await request(`/api/v1/machines/${machine}/commands`, { method: 'POST', body: JSON.stringify(body) })
        ).json()) as { id: string }
      ).id
    const done = await run({ cmd: 'echo hello' })
    const asking = await run({ cmd: 'read answer; echo "got $answer"', interactive: true, wait: 0 })
    const long = await run({ cmd: 'sleep 60', wait: 0 })
    return {
      run_command: { machine, cmd: 'uname -m' },
      run_script: { machine, script: 'for n in 1 2 3; do echo "step $n"; done', args: ['x'] },
      get_command: { id: done },
      read_output: { id: done, offset: 0 },
      send_input: { id: asking, data: 'yes\n' },
      signal_command: { id: long },
      list_commands: { machine },
    }
  },
}
