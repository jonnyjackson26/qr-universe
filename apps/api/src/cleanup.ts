import { inArray, lt, not } from 'drizzle-orm'
import type { Services } from './context.ts'
import { invites, linkCodes, qrCodes, rateLimits } from './db/schema.ts'
import { isLive } from './lib/access.ts'
import { DAY } from './lib/rate-limit.ts'

/** Guest codes pause after 5 days. This many days later they're gone for good. */
export const DAYS_PAUSED = 25

/** Runs once a day. Safe to run twice. */
export async function cleanUp({ db, auth }: Services) {
  const before = (seconds: number) => new Date(Date.now() - seconds * 1000)
  const deleted = await db.delete(qrCodes).where(lt(qrCodes.expiresAt, before(DAYS_PAUSED * DAY))).returning({ ownerId: qrCodes.ownerId })
  await db.delete(linkCodes).where(lt(linkCodes.createdAt, before(DAY)))
  await db.delete(invites).where(not(isLive()))
  await db.delete(rateLimits).where(lt(rateLimits.windowStart, Math.floor(Date.now() / 1000) - 2 * DAY))

  // Guests exist only for their codes. Remove the ones with none left.
  const owners = [...new Set(deleted.map((row) => row.ownerId))]
  const keeping = owners.length ? await db.selectDistinct({ id: qrCodes.ownerId }).from(qrCodes).where(inArray(qrCodes.ownerId, owners)) : []
  let guests = 0
  for (const id of owners.filter((owner) => !keeping.some((row) => row.id === owner))) {
    try {
      const user = await auth.getUserById(id)
      if (!user?.is_anonymous) continue
      await auth.deleteUser(id)
      guests++
    } catch (error) {
      console.error('cleanup: could not remove a guest', error)
    }
  }
  return { qrCodes: deleted.length, guests }
}
