/**
 * The kit's `Jobs` on a Node timer, for a server with no queue: a job runs after its delay in this process. Nothing
 * survives a restart here, so what must (a delivery) is also kept in the database and sent again by a sweep at start.
 * On Workers, `queueJobs(env.JOBS)` takes its place unchanged.
 *
 * @example
 * const jobs = timerJobs<{ deliveryId: string }>((job) => webhooks.deliver(job.deliveryId))
 */
import type { Jobs } from '../kit/index.js'

export const timerJobs = <Job>(run: (job: Job) => Promise<void> | void): Jobs<Job> & { stop: () => void } => {
  const timers = new Set<ReturnType<typeof setTimeout>>()
  return {
    send: async (job, { delaySeconds = 0 } = {}) => {
      const timer = setTimeout(() => {
        timers.delete(timer)
        void Promise.resolve(run(job)).catch((error) => console.error('jobs: a job failed', error))
      }, delaySeconds * 1000)
      timer.unref?.()
      timers.add(timer)
    },
    stop: () => {
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    },
  }
}
