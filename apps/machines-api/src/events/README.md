# events

An event feed: what happened, in order. Each event gets a `seq`; readers ask for the ones after the last `seq` they
saw, long-polling for the next, or follow live over Server-Sent Events, where each event's `id` is its `seq`.
In-process listeners hear each event once it is stored, so one bus serves the feed, webhooks and the app's own
reactions.

## Use it when

- Agents or scripts need to learn what changed (a job ended, a resource is about to expire) without polling each
  resource, and must not miss anything between two looks.
- Several parts of the app react to the same happening (end a resource's children, notify a webhook).

## Don't use it when

- You need one job's output as it is written: that is a byte log (the `streams` part).

## Wire it

```ts
import { createEvents, followEvents, resumeAfter } from './events/index.js'

const events = await createEvents(db) // migrates the `events` table
await events.emit('build.ended', { subject: build.id, scope: project.id, owner: caller.name, data: { status } })
events.on((event) => { if (event.type === 'build.ended') … })

// GET /api/v1/events?after=&wait=
const page = await events.read({ after, scope, types, owner }, { waitSeconds, signal: c.req.raw.signal })
if (accept.includes('text/event-stream')) return followEvents(c, events, { after: resumeAfter(c, after), scope })
```

Call `events.prune()` from a timer: events older than `retainDays` (7) and past `maxRows` (100,000) go.

## Rules

- `type` is `<noun>.<past-tense verb>` (`build.ended`); `data` says what changed, never the whole resource.
- `subject` is the thing it is about, `scope` what it belongs to (a command's events carry its machine), so one
  filter reads a resource's whole story. `scope` defaults to `subject`.
- `owner` null means everyone may see it; a reader with an owner sees its own and everyone's.
- A read that waits answers the moment an event is stored (no polling) and gives `nextAfter` either way, so a loop
  of `after = nextAfter` never misses or repeats one.
- Listeners run after the event is stored, one at a time; one that throws is logged and the rest still run.
