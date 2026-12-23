import { waitUntil } from '@vercel/functions'
import { createApp } from './app.ts'
import { createAuthClient } from './auth/client.ts'
import { connect } from './db/client.ts'
import { readEnv } from './env.ts'

/** The same app, as a Vercel Function. Vercel sets X-Forwarded-For and the location headers itself. */
const env = readEnv({ ...process.env, TRUST_PROXY: 'true', GEO_HEADERS: 'vercel' })
const { db } = connect(env.DATABASE_URL)
const app = createApp({
  env,
  db,
  auth: createAuthClient(env),
  later: (work) => waitUntil(work.catch((error) => console.error('background work failed', error))),
})

export default { fetch: (request: Request) => app.fetch(request) }
