/**
 * Loaner's jobs: one task, one command, listed first by `loaner` alone. Each one does what the MCP tools can't carry:
 * a folder from this computer, a log followed live, a browser opened.
 */
import type { Job } from '../engine/job.js'
import { deploy } from './deploy.js'
import { logs } from './logs.js'
import { open } from './open.js'
import { publish } from './publish.js'

export const jobs: Job[] = [deploy, publish, logs, open]
