// A Hono API: `npx loaner-sdk deploy` runs its "start" script, which listens on $PORT
import { serve } from '@hono/node-server'
import { Hono } from 'hono'

const app = new Hono()
  .get('/', (c) => c.text(`Hello from ${process.env.GREETING ?? 'Hono'} on Loaner`))
  .get('/api/time', (c) => c.json({ now: new Date().toISOString() }))

serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 3000), hostname: '0.0.0.0' })
