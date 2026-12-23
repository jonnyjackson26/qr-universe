import { fileURLToPath } from 'node:url'
import { runMigrations } from './db/client.ts'

/** Used by the Vercel build. The self-hosted server does this when it starts. */
// Shared connection pools can't hold a lock, so migrations get their own connection.
const url = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL
if (!url) throw new Error('Set DATABASE_URL')
await runMigrations(url, fileURLToPath(new URL('../migrations', import.meta.url)))
console.log('Database is up to date')
