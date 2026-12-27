import { z } from '@hono/zod-openapi'
import { and, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { ApiError } from '../context.ts'
import type { Db } from '../db/client.ts'
import { invites, qrCodePeople, qrCodes } from '../db/schema.ts'

/** Who may do what with a QR code. Each role can do everything the ones before it can. */
export const ROLES = ['viewer', 'editor', 'admin', 'owner'] as const
export const Role = z.enum(ROLES)
export type Role = (typeof ROLES)[number]

export const atLeast = (role: Role, needed: Role) => ROLES.indexOf(role) >= ROLES.indexOf(needed)

const NEEDS: Record<Role, string> = {
  viewer: '',
  editor: 'You can only look at this QR code. Ask its owner to let you edit it.',
  admin: 'Only the owner and admins can manage people.',
  owner: 'Only the owner can do this.',
}

/** Every QR code with what one person needs to know about it. Narrow it down with `canSee`. */
export const selectCodes = (db: Db, userId: string) =>
  db
    .select({
      row: qrCodes,
      scanCount: sql<number>`(select count(*)::int from app.scans s where s.qr_code_id = "qr_codes"."id")`,
      people: sql<number>`(select count(*)::int from app.qr_code_people p where p.qr_code_id = "qr_codes"."id")`,
      ownerName: sql<string | null>`(select name from app.profiles where user_id = "qr_codes"."owner_id")`,
      role: sql<Role>`case when "qr_codes"."owner_id" = ${userId} then 'owner'
        else (select role from app.qr_code_people p where p.qr_code_id = "qr_codes"."id" and p.user_id = ${userId}) end`,
    })
    .from(qrCodes)
    .$dynamic()

export type Found = Awaited<ReturnType<typeof selectCodes>>[number]

/** Yours, or shared with you. */
export const canSee = (db: Db, userId: string) =>
  or(
    eq(qrCodes.ownerId, userId),
    inArray(qrCodes.id, db.select({ id: qrCodePeople.qrCodeId }).from(qrCodePeople).where(eq(qrCodePeople.userId, userId))),
  )

/** One QR code, if this person may. To strangers it doesn't exist. */
export async function findCode(db: Db, id: string, userId: string, needed: Role = 'viewer'): Promise<Found> {
  const [found] = await selectCodes(db, userId).where(and(eq(qrCodes.id, id), canSee(db, userId)))
  if (!found) throw new ApiError(404, 'not_found', 'There is no QR code with that ID.')
  if (!atLeast(found.role, needed)) throw new ApiError(403, 'role', NEEDS[needed])
  return found
}

/** Invites that still let people in. */
export const isLive = () =>
  and(
    or(isNull(invites.expiresAt), gt(invites.expiresAt, sql`now()`)),
    or(isNull(invites.maxUses), lt(invites.uses, invites.maxUses)),
  )!
