import { createRoute, z } from '@hono/zod-openapi'
import { and, desc, eq, lt } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { Services } from '../context.ts'
import { history, profiles } from '../db/schema.ts'
import { findCode } from '../lib/access.ts'
import { HISTORY } from '../lib/history.ts'
import { errors, json, router, security } from './shared.ts'

const Who = z.object({ id: z.uuid(), name: z.string().nullable(), you: z.boolean() })

const HistoryEntry = z
  .object({
    id: z.string(),
    what: z.enum(HISTORY).openapi({ description: 'What changed, or what happened to someone' }),
    action: z.enum(['added', 'changed', 'removed']).openapi({ description: 'Whether something was filled in, replaced or emptied' }),
    to: z.string().nullable().openapi({ description: 'The new value. For people, their role. Null if there is none, and for logos.' }),
    by: Who.nullable().openapi({ description: 'Who did it. Null once they delete their account.' }),
    person: Who.nullable().openapi({ description: 'Whose role changed or who was removed. Null once they delete their account.' }),
    apiKey: z.boolean().openapi({ description: 'True if it was done with an API key' }),
    at: z.iso.datetime(),
  })
  .openapi('HistoryEntry')

/** /v1/qr-codes/{id}/history. Mounted after the QR code routes, which check who's asking. */
export function historyRoutes({ db }: Services) {
  const app = router()
  app.openapi(
    createRoute({
      method: 'get', path: '/{id}/history', tags: ['QR codes'], security,
      summary: 'See what changed, newest first',
      description: 'Changes to the QR code and to who is on it. Everyone on the QR code can see this. Changes from before December 28, 2026 were not kept.',
      request: {
        params: z.object({ id: z.uuid() }),
        query: z.object({
          limit: z.coerce.number().int().min(1).max(100).default(50),
          cursor: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional().openapi({ description: 'nextCursor from the previous page' }),
        }),
      },
      responses: { 200: json(z.object({ items: z.array(HistoryEntry), nextCursor: z.string().nullable() }), 'One page'), 400: errors[400], 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      const { userId } = c.get('actor')
      const { row } = await findCode(db, c.req.valid('param').id, userId)
      const { limit, cursor } = c.req.valid('query')
      const people = alias(profiles, 'people')
      const rows = await db
        .select({ entry: history, byName: profiles.name, personName: people.name })
        .from(history)
        .leftJoin(profiles, eq(profiles.userId, history.userId))
        .leftJoin(people, eq(people.userId, history.personId))
        .where(and(eq(history.qrCodeId, row.id), cursor ? lt(history.id, cursor) : undefined))
        .orderBy(desc(history.id))
        .limit(limit + 1)
      const page = rows.slice(0, limit)
      const who = (id: string | null, name: string | null) => (id ? { id, name, you: id === userId } : null)
      const items = page.map(({ entry, byName, personName }) => ({
        id: String(entry.id),
        what: entry.what,
        action: entry.before === null ? ('added' as const) : entry.after === null ? ('removed' as const) : ('changed' as const),
        to: entry.what === 'logo' ? null : entry.after,
        by: who(entry.userId, byName),
        person: who(entry.personId, personName),
        apiKey: entry.viaKey,
        at: entry.createdAt.toISOString(),
      }))
      return c.json({ items, nextCursor: rows.length > limit ? items.at(-1)!.id : null }, 200)
    },
  )
  return app
}
