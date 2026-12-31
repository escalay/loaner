import { Hono } from 'hono'
import { expect, it } from 'vitest'
import { type Caller, testDb } from '../../kit/index.js'
import { createAccess } from './access.js'

it('scopes customer machines by account ID across sign-in methods, separately from staff and other accounts', async () => {
  const access = createAccess({ db: await testDb(), open: false, fixedKeys: [] })
  const app = new Hono<{ Variables: { caller: Caller } }>()
  app.get('/:id', (c) => {
    const via = c.req.query('via') === 'key' ? 'key' : 'web'
    c.set('caller', { kind: 'user', id: c.req.param('id'), via, email: 'owner@example.org', scopes: ['read'] })
    return c.json({
      owner: access.ownerFor(c),
      scope: access.scope(c),
      mine: access.canSee(c, 'user:usr_1'),
      team: access.canSee(c, 'owner@example.org'),
      unowned: access.canSee(c, null),
    })
  })

  for (const path of ['/usr_1', '/usr_1?via=key']) {
    expect(await (await app.request(path)).json()).toEqual({
      owner: 'user:usr_1',
      scope: 'user:usr_1',
      mine: true,
      team: false,
      unowned: false,
    })
  }
  expect(await (await app.request('/usr_2')).json()).toMatchObject({ scope: 'user:usr_2', mine: false })
})
