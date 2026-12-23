import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import * as schema from './schema.ts'

export function connect(url: string) {
  // prepare: false also works through Supabase cloud's connection pooler.
  const client = postgres(url, { prepare: false, max: 10, onnotice: () => {} })
  return { db: drizzle(client, { schema }), close: () => client.end() }
}

export type Db = ReturnType<typeof connect>['db']

export async function runMigrations(url: string, folder: string) {
  const client = postgres(url, { prepare: false, max: 1, onnotice: () => {} })
  try {
    // One server at a time, if several start together.
    await client`select pg_advisory_lock(7234001)`
    await migrate(drizzle(client), { migrationsFolder: folder, migrationsSchema: 'app_migrations' })
  } finally {
    await client.end()
  }
}
