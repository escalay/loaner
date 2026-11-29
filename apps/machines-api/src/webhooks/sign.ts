/**
 * Standard Webhooks signatures (standardwebhooks.com): `v1,<base64 HMAC-SHA256 of "<id>.<timestamp>.<body>">` with
 * the secret's bytes, a secret written `whsec_<base64>`. Web Crypto only, so it runs on Node and Workers alike.
 *
 * @example
 * const headers = await signedHeaders(secret, { id: event.id, timestamp: now, body })
 * await verifySignature(secret, request.headers, body) // a receiver's check: true when it is ours and fresh
 */
const encoder = new TextEncoder()
const base64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
const unbase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0))

/** A new secret: 32 random bytes as `whsec_<base64>`, shown once. */
export const newWebhookSecret = () => `whsec_${base64(crypto.getRandomValues(new Uint8Array(32)))}`

const keyOf = (secret: string) =>
  crypto.subtle.importKey('raw', unbase64(secret.replace(/^whsec_/, '')), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ])

export const signature = async (secret: string, id: string, timestamp: number, body: string) =>
  `v1,${base64(await crypto.subtle.sign('HMAC', await keyOf(secret), encoder.encode(`${id}.${timestamp}.${body}`)))}`

/** The three headers a delivery carries. */
export const signedHeaders = async (
  secret: string,
  { id, timestamp, body }: { id: string; timestamp: number; body: string },
) => ({
  'webhook-id': id,
  'webhook-timestamp': String(timestamp),
  'webhook-signature': await signature(secret, id, timestamp, body),
})

/** A receiver's check: the signature is ours and the timestamp within `toleranceSeconds` (5 minutes). */
export const verifySignature = async (
  secret: string,
  headers: Headers,
  body: string,
  { toleranceSeconds = 300, now = Date.now() } = {},
) => {
  const id = headers.get('webhook-id')
  const timestamp = Number(headers.get('webhook-timestamp'))
  const given = (headers.get('webhook-signature') ?? '').split(' ')
  if (!id || !Number.isFinite(timestamp) || Math.abs(now / 1000 - timestamp) > toleranceSeconds) return false
  const expected = await signature(secret, id, timestamp, body)
  return given.includes(expected)
}
