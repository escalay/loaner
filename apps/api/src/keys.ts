/**
 * Prints a new admin key and OAuth signing key as .env lines: `docker compose run --rm loaner keys >> .env`. Each run
 * makes new ones; keep them where your other secrets live.
 */
import { randomBytes } from 'node:crypto'
import { generateOAuthKey } from './kit/oauth/index.js'

console.log(`ADMIN_KEY=${randomBytes(32).toString('base64url')}`)
console.log(`OAUTH_SIGNING_KEY='${await generateOAuthKey()}'`)
