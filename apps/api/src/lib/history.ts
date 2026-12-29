import type { Db } from '../db/client.ts'
import { history, type qrCodes } from '../db/schema.ts'
import type { Actor } from '../context.ts'

/** Everything history can be about. The website and app put these into words. */
export const HISTORY = [
  'created', 'name', 'type',
  'url', 'appStoreUrl', 'playStoreUrl', 'fallbackUrl',
  'firstName', 'lastName', 'organization', 'title', 'phone', 'email', 'website',
  'foreground', 'background', 'dots', 'corners', 'logo',
  'joined', 'role', 'left', 'removed',
] as const
export type HistoryKind = (typeof HISTORY)[number]

type Row = typeof qrCodes.$inferSelect
type Change = Pick<typeof history.$inferInsert, 'what' | 'before' | 'after' | 'personId'>
/** The database, or a transaction in it. */
type Writer = Pick<Db, 'insert'>

const DETAILS = ['url', 'appStoreUrl', 'playStoreUrl', 'fallbackUrl', 'firstName', 'lastName', 'organization', 'title', 'phone', 'email', 'website'] as const
const STYLE = ['foreground', 'background', 'dots', 'corners'] as const

/** What's really different, one entry each. Never Wi-Fi details: they can't change, and hold a password. */
export function changesBetween(old: Row, now: Row): Change[] {
  const changes: Change[] = []
  const add = (what: HistoryKind, before: string | null = null, after: string | null = null) => {
    if (before !== after) changes.push({ what, before, after })
  }
  add('name', old.name, now.name)

  const switched = old.type !== now.type
  // The old details go with the type, so they aren't also listed as removed one by one.
  if (switched) changes.push({ what: 'type', before: JSON.stringify({ type: old.type, data: old.data }), after: now.type })
  if (now.type !== 'wifi') {
    const before = (switched ? {} : old.data) as Record<string, string | undefined>
    const after = now.data as Record<string, string | undefined>
    for (const key of DETAILS) add(key, before[key], after[key])
  }

  for (const key of STYLE) add(key, old.style[key], now.style[key])
  // Logos are big, so only that there was one is kept.
  if ((old.style.logo ?? null) !== (now.style.logo ?? null)) changes.push({ what: 'logo', before: old.style.logo ? 'logo' : null, after: now.style.logo ? 'logo' : null })
  return changes
}

/** Call it in the same transaction as the change, so neither is there without the other. */
export async function record(db: Writer, qrCodeId: string, actor: Actor, changes: Change[]) {
  if (!changes.length) return
  await db.insert(history).values(changes.map((change) => ({ ...change, qrCodeId, userId: actor.userId, viaKey: actor.via === 'key' })))
}
