import { serve } from '@hono/node-server'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.ts'
import { createAuthClient } from './auth/client.ts'
import { cleanUp } from './cleanup.ts'
import type { Services } from './context.ts'
import { connect, runMigrations } from './db/client.ts'
import { readEnv } from './env.ts'
import { website } from './web.ts'

const env = readEnv()
// Next to src/ in development, and next to dist/ in the Docker image.
const migrations = fileURLToPath(new URL('../migrations', import.meta.url))
if (!existsSync(migrations)) throw new Error(`Missing ${migrations}`)
await runMigrations(env.DATABASE_URL, migrations)

const { db, close } = connect(env.DATABASE_URL)
const pending = new Set<Promise<unknown>>()
const services: Services = {
  env,
  db,
  auth: createAuthClient(env),
  later: (work) => {
    const tracked = work.catch((error) => console.error('background work failed', error)).finally(() => pending.delete(tracked))
    pending.add(tracked)
  },
}

// API routes first, then the website's files.
const app = createApp(services, env.WEB_DIR ? website(env.WEB_DIR) : undefined)
const server = serve({ fetch: app.fetch, port: env.PORT }, ({ port }) => {
  console.log(`${env.APP_NAME} is running at ${env.PUBLIC_URL} (port ${port})`)
})

const daily = setInterval(() => services.later(cleanUp(services)), 24 * 3600 * 1000)
services.later(cleanUp(services))

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    clearInterval(daily)
    server.close(async () => {
      await Promise.allSettled(pending)
      await close()
      process.exit(0)
    })
  })
}
