/**
 * An event feed: what happened, in order, read after the last `seq` you saw (long-polled) or followed live over SSE.
 *
 * @example
 * import { createEvents, followEvents, resumeAfter } from './events/index.js'
 */
export * from './follow.js'
export * from './store.js'
