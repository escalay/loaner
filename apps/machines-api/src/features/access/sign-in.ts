/**
 * Approving an agent's OAuth sign-in on a self-hosted box: the box has no single sign-on, so whoever holds its admin
 * key (ADMIN_KEY) approves, on this page. Each signed-in client then reaches only what it makes, like a made key.
 */
import { timingSafeEqual } from 'node:crypto'
import type { Context, Hono } from 'hono'
import { hashApiKey } from '../../kit/index.js'
import type { createOAuth, SignInAsk } from '../../kit/oauth/index.js'

export const APPROVE_PATH = '/oauth/approve'

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)

const page = (ask: SignInAsk, note = '') => `<!doctype html>
<meta charset="utf-8"><meta name="referrer" content="same-origin"><meta name="viewport" content="width=device-width">
<title>Sign in to Machines API</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem}input,button{font:inherit;padding:.5rem;width:100%;box-sizing:border-box;margin-top:.5rem}.note{color:#b3261e}</style>
<h1>Sign in to Machines API</h1>
<p><strong>${escape(ask.client.name)}</strong> asks to use this server's machines, then returns to
${ask.onThisComputer ? 'an app on this computer' : escape(ask.redirectHost)}.</p>
<p>It will see only the machines it makes. To let it, enter this server's admin key.</p>
${note ? `<p class="note">${escape(note)}</p>` : ''}
<form method="post" action="${APPROVE_PATH}">
<input type="hidden" name="ticket" value="${escape(ask.ticket)}">
<input name="key" type="password" autocomplete="off" aria-label="Admin key" placeholder="Admin key" required>
<button name="decision" value="approve">Approve</button>
<button name="decision" value="deny">Deny</button>
</form>`

type OAuth = NonNullable<ReturnType<typeof createOAuth>>

const sameKey = (key: string, hash: string) => {
  const given = Buffer.from(hashApiKey(key), 'hex')
  const wanted = Buffer.from(hash, 'hex')
  return given.length === wanted.length && timingSafeEqual(given, wanted)
}

/** The kit's `approve` hook: every sign-in starts at this page. */
export const askForAdminKey = async (c: Context, ask: SignInAsk) => c.html(page(ask))

/** The page's form: the admin key approves (or anyone denies); the sign-in's machines are its own. */
// oxlint-disable-next-line typescript/no-explicit-any -- the app's Hono carries its own env types
export const registerSignIn = (app: Hono<any>, oauth: OAuth, adminHash: string | undefined) => {
  app.post(APPROVE_PATH, async (c) => {
    const body = await c.req.parseBody()
    const ticket = String(body.ticket ?? '')
    const ask = await oauth.ticketOf(c, ticket)
    if (!ask)
      return c.html(
        (await oauth.answeredOf(c, ticket)) === 'approved'
          ? '<p>Already approved: return to your app.</p>'
          : '<p>This sign-in expired: start again from your app.</p>',
        400,
      )
    if (body.decision === 'deny') return oauth.complete(c, ask.ticket, 'deny')
    if (!adminHash)
      return c.html(page(ask, 'This server has no admin key (ADMIN_KEY), so no sign-in can be approved.'), 403)
    if (!sameKey(String(body.key ?? ''), adminHash))
      return c.html(page(ask, 'That is not this server’s admin key.'), 403)
    return oauth.complete(c, ask.ticket, { approver: 'admin', scopes: ask.scopes })
  })
}
