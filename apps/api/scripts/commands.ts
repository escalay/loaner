/**
 * Writes packages/sdk/cli/commands.json: the `loaner` command's commands as this server offers them, which the CLI
 * shows before it is signed in. Run after changing a tool's `cli`, or a job in packages/sdk/cli/jobs.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { jobs } from '../../../packages/sdk/cli/jobs/index.js'
import { createApp, VERSION } from '../src/app.js'
import { testDb } from '../src/kit/index.js'
import { mountedMcp } from '../src/kit/mcp/index.js'
import { cliSnapshot } from '../src/kit/testing/index.js'

const app = await createApp({ db: await testDb(), env: { STATE_DIR: mkdtempSync(join(tmpdir(), 'commands-')) } })
const { tools, resources } = mountedMcp(app)
const snapshot = cliSnapshot({ app: 'loaner', version: VERSION, tools, resources, jobs })
writeFileSync(
  new URL('../../../packages/sdk/cli/commands.json', import.meta.url),
  `${JSON.stringify(snapshot, null, 2)}\n`,
)
console.log(`Wrote ${snapshot.commands.length} commands to packages/sdk/cli/commands.json`)
process.exit(0)
