import { createRoute, z } from '@hono/zod-openapi'
import { and, count, desc, eq, sql } from 'drizzle-orm'
import { ApiError, type Actor, type Services } from '../context.ts'
import { invites, profiles, qrCodePeople, qrCodes } from '../db/schema.ts'
import { atLeast, findCode, isLive, Role } from '../lib/access.ts'
import { record } from '../lib/history.ts'
import { newInviteToken } from '../lib/crypto.ts'
import { allow, DAY, HOUR } from '../lib/rate-limit.ts'
import { errors, identify, json, router, security, signedIn } from './shared.ts'

export const MAX_PEOPLE = 100
export const MAX_INVITES = 20

const Person = z
  .object({
    id: z.uuid(),
    name: z.string().nullable(),
    role: Role,
    you: z.boolean(),
  })
  .openapi('Person')

const InviteRole = z.enum(['viewer', 'editor'])

const CreateInvite = z
  .strictObject({
    role: InviteRole.default('viewer').openapi({ description: 'To make someone an admin, change their role after they join.' }),
    maxUses: z.number().int().min(1).max(MAX_PEOPLE).nullable().default(null).openapi({ description: 'How many people can join with it. Null for no limit.' }),
    expiresInDays: z.number().int().min(1).max(365).nullable().default(7).openapi({ description: 'Null for never' }),
  })
  .openapi('CreateInvite')

const Invite = z
  .object({
    id: z.uuid(),
    url: z.string().openapi({ example: 'https://qr-universe.com/join/...', description: 'Anyone who has this can join, so only send it to people you trust' }),
    role: InviteRole,
    maxUses: z.number().int().nullable(),
    uses: z.number().int(),
    expiresAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
  })
  .openapi('Invite')

const InvitePreview = z
  .object({
    qrCode: z.object({ id: z.uuid(), name: z.string() }),
    role: InviteRole,
    invitedBy: z.string().nullable(),
    yourRole: Role.nullable().openapi({ description: 'Set if you are signed in and already have access' }),
  })
  .openapi('InvitePreview')

const params = z.object({ id: z.uuid() })
const personParams = params.extend({ personId: z.uuid() })
const inviteParams = params.extend({ inviteId: z.uuid() })
const tokenParams = z.object({ token: z.string().min(1).max(64) })

const gone = () => new ApiError(410, 'invite_gone', 'This invite link doesn’t work anymore. Ask for a new one.')

/** Sharing needs an account that lasts, and a name for other people to see. */
async function readyToShare({ db }: Services, actor: Actor) {
  if (actor.guest) throw new ApiError(403, 'guest', 'Sign up free to share QR codes.')
  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, actor.userId))
  if (!profile) throw new ApiError(400, 'name_needed', 'Choose the name other people will see first.')
}

/** /v1/qr-codes/{id}/people and /invites. Mounted after the QR code routes, which check who's asking. */
export function peopleRoutes(services: Services) {
  const { db, env } = services
  const app = router()

  const presentInvite = (row: typeof invites.$inferSelect): z.input<typeof Invite> => ({
    id: row.id,
    url: `${env.PUBLIC_URL}/join/${row.token}`,
    role: row.role,
    maxUses: row.maxUses,
    uses: row.uses,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  })

  app.openapi(
    createRoute({
      method: 'get', path: '/{id}/people', tags: ['Sharing'], security,
      summary: 'List who a QR code is shared with', description: 'The owner comes first. Everyone on the QR code can see this.',
      request: { params }, responses: { 200: json(z.object({ items: z.array(Person) }), 'The people'), 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      const { userId } = c.get('actor')
      const { row, ownerName } = await findCode(db, c.req.valid('param').id, userId)
      const people = await db
        .select({ id: qrCodePeople.userId, name: profiles.name, role: qrCodePeople.role })
        .from(qrCodePeople)
        .leftJoin(profiles, eq(profiles.userId, qrCodePeople.userId))
        .where(eq(qrCodePeople.qrCodeId, row.id))
        .orderBy(qrCodePeople.createdAt, qrCodePeople.userId)
      const everyone = [{ id: row.ownerId, name: ownerName, role: 'owner' as const }, ...people]
      return c.json({ items: everyone.map((person) => ({ ...person, you: person.id === userId })) }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'patch', path: '/{id}/people/{personId}', tags: ['Sharing'], security,
      summary: 'Change someone’s role', description: 'For the owner and admins. The owner’s own role can’t change.',
      request: { params: personParams, body: { required: true, content: { 'application/json': { schema: z.strictObject({ role: z.enum(['viewer', 'editor', 'admin']) }) } } } },
      responses: { 204: { description: 'Changed' }, 400: errors[400], 401: errors[401], 403: errors[403], 404: errors[404] },
    }),
    async (c) => {
      const { id, personId } = c.req.valid('param')
      const actor = c.get('actor')
      const { row } = await findCode(db, id, actor.userId, 'admin')
      if (personId === row.ownerId) throw new ApiError(400, 'owner', 'The owner’s role can’t change.')
      const { role } = c.req.valid('json')
      await db.transaction(async (tx) => {
        const them = and(eq(qrCodePeople.qrCodeId, row.id), eq(qrCodePeople.userId, personId))
        const [before] = await tx.select().from(qrCodePeople).where(them).for('update')
        if (!before) throw new ApiError(404, 'not_found', 'They aren’t on this QR code.')
        if (before.role === role) return
        await tx.update(qrCodePeople).set({ role }).where(them)
        await record(tx, row.id, actor, [{ what: 'role', personId, before: before.role, after: role }])
      })
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete', path: '/{id}/people/{personId}', tags: ['Sharing'], security,
      summary: 'Remove someone, or leave',
      description: 'The owner and admins can remove anyone but the owner. Everyone else can only remove themselves. A removed person can come back with an invite link that still works, so delete those too if they shouldn’t.',
      request: { params: personParams }, responses: { 204: { description: 'Removed' }, 400: errors[400], 401: errors[401], 403: errors[403], 404: errors[404] },
    }),
    async (c) => {
      const { id, personId } = c.req.valid('param')
      const actor = c.get('actor')
      const leaving = personId === actor.userId
      const { row } = await findCode(db, id, actor.userId, leaving ? 'viewer' : 'admin')
      if (personId === row.ownerId) throw new ApiError(400, 'owner', 'The owner can’t be removed.')
      await db.transaction(async (tx) => {
        const [removed] = await tx
          .delete(qrCodePeople)
          .where(and(eq(qrCodePeople.qrCodeId, row.id), eq(qrCodePeople.userId, personId)))
          .returning()
        if (!removed) throw new ApiError(404, 'not_found', 'They aren’t on this QR code.')
        await record(tx, row.id, actor, [{ what: leaving ? 'left' : 'removed', personId, before: removed.role }])
      })
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'get', path: '/{id}/invites', tags: ['Sharing'], security,
      summary: 'List the invite links that work', description: 'For the owner and admins. Not for read-only API keys, because a link lets people in.',
      request: { params }, responses: { 200: json(z.object({ items: z.array(Invite) }), 'The links'), 401: errors[401], 403: errors[403], 404: errors[404] },
    }),
    async (c) => {
      const actor = c.get('actor')
      if (actor.access === 'read') throw new ApiError(403, 'read_only', 'This API key can only read, and an invite link lets people in.')
      const { row } = await findCode(db, c.req.valid('param').id, actor.userId, 'admin')
      const rows = await db.select().from(invites).where(and(eq(invites.qrCodeId, row.id), isLive())).orderBy(desc(invites.createdAt), invites.id)
      return c.json({ items: rows.map(presentInvite) }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post', path: '/{id}/invites', tags: ['Sharing'], security,
      summary: 'Make an invite link', description: 'For the owner and admins. Whoever opens it can join until it runs out or you delete it. You need a name first: see `PATCH /v1/me`.',
      request: { params, body: { required: true, content: { 'application/json': { schema: CreateInvite } } } },
      responses: { 201: json(Invite, 'Send this link to people'), ...errors },
    }),
    async (c) => {
      const actor = c.get('actor')
      const { row } = await findCode(db, c.req.valid('param').id, actor.userId, 'admin')
      await readyToShare(services, actor)
      if (!(await allow(db, `invite:${actor.userId}`, 100, HOUR))) throw new ApiError(429, 'rate_limited', 'Too many new links. Try again in an hour.')
      const { role, maxUses, expiresInDays } = c.req.valid('json')
      const saved = await db.transaction(async (tx) => {
        // One at a time for each QR code, so the limit holds.
        await tx.select({ id: qrCodes.id }).from(qrCodes).where(eq(qrCodes.id, row.id)).for('update')
        const [live] = await tx.select({ total: count() }).from(invites).where(and(eq(invites.qrCodeId, row.id), isLive()))
        if (live!.total >= MAX_INVITES) throw new ApiError(400, 'too_many_invites', `A QR code can have ${MAX_INVITES} invite links. Turn one off first.`)
        const [made] = await tx
          .insert(invites)
          .values({
            qrCodeId: row.id, token: newInviteToken(), role, maxUses, createdBy: actor.userId,
            expiresAt: expiresInDays === null ? null : new Date(Date.now() + expiresInDays * DAY * 1000),
          })
          .returning()
        return made!
      })
      return c.json(presentInvite(saved), 201)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete', path: '/{id}/invites', tags: ['Sharing'], security,
      summary: 'Turn off every invite link', description: 'People who joined already stay.',
      request: { params }, responses: { 204: { description: 'Turned off' }, 401: errors[401], 403: errors[403], 404: errors[404] },
    }),
    async (c) => {
      const { row } = await findCode(db, c.req.valid('param').id, c.get('actor').userId, 'admin')
      await db.delete(invites).where(eq(invites.qrCodeId, row.id))
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete', path: '/{id}/invites/{inviteId}', tags: ['Sharing'], security,
      summary: 'Turn off an invite link', description: 'People who joined with it stay.',
      request: { params: inviteParams }, responses: { 204: { description: 'Turned off' }, 401: errors[401], 403: errors[403], 404: errors[404] },
    }),
    async (c) => {
      const { id, inviteId } = c.req.valid('param')
      const { row } = await findCode(db, id, c.get('actor').userId, 'admin')
      const deleted = await db.delete(invites).where(and(eq(invites.id, inviteId), eq(invites.qrCodeId, row.id))).returning({ id: invites.id })
      if (!deleted.length) throw new ApiError(404, 'not_found', 'There is no invite link with that ID.')
      return c.body(null, 204)
    },
  )

  return app
}

/** /v1/invites/{token}: what someone sees after opening a link. */
export function inviteRoutes(services: Services) {
  const { db } = services
  const app = router()
  app.use('/:token/accept', signedIn(services))

  app.openapi(
    createRoute({
      method: 'get', path: '/{token}', tags: ['Sharing'], security: [{}, ...security],
      summary: 'See what an invite link is for', description: 'Works without signing in. Doesn’t join anything.',
      request: { params: tokenParams }, responses: { 200: json(InvitePreview, 'The invite'), 410: errors[410] },
    }),
    async (c) => {
      const [found] = await db
        .select({
          invite: invites, code: qrCodes,
          invitedBy: sql<string | null>`coalesce((select name from app.profiles where user_id = "invites"."created_by"), (select name from app.profiles where user_id = "qr_codes"."owner_id"))`,
        })
        .from(invites)
        .innerJoin(qrCodes, eq(qrCodes.id, invites.qrCodeId))
        .where(and(eq(invites.token, c.req.valid('param').token), isLive()))
      if (!found) throw gone()
      const actor = await identify(services, c.req.header('authorization'))
      const yours = actor && (await findCode(db, found.code.id, actor.userId).catch((error) => {
        if (error instanceof ApiError && error.status === 404) return null
        throw error
      }))
      c.header('cache-control', 'no-store')
      return c.json({ qrCode: { id: found.code.id, name: found.code.name }, role: found.invite.role, invitedBy: found.invitedBy, yourRole: yours?.role ?? null }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post', path: '/{token}/accept', tags: ['Sharing'], security,
      summary: 'Join a QR code', description: 'You need an account and a name: see `PATCH /v1/me`. If you have access already, this can raise your role but never lowers it.',
      request: { params: tokenParams }, responses: { 200: json(z.object({ qrCodeId: z.uuid(), role: Role }), 'You’re in'), ...errors },
    }),
    async (c) => {
      const actor = c.get('actor')
      await readyToShare(services, actor)
      const result = await db.transaction(async (tx) => {
        // Locks the QR code and then the invite, so neither limit can be passed by joining together.
        const [target] = await tx.select({ id: invites.qrCodeId }).from(invites).where(eq(invites.token, c.req.valid('param').token))
        if (!target) throw gone()
        const [code] = await tx.select({ id: qrCodes.id, ownerId: qrCodes.ownerId }).from(qrCodes).where(eq(qrCodes.id, target.id)).for('update')
        const [invite] = await tx.select().from(invites).where(and(eq(invites.token, c.req.valid('param').token), isLive())).for('update')
        if (!code || !invite) throw gone()

        if (code.ownerId === actor.userId) return { qrCodeId: code.id, role: 'owner' as const }
        const [person] = await tx.select().from(qrCodePeople).where(and(eq(qrCodePeople.qrCodeId, code.id), eq(qrCodePeople.userId, actor.userId)))
        if (person && atLeast(person.role, invite.role)) return { qrCodeId: code.id, role: person.role }
        if (!person) {
          const [people] = await tx.select({ total: count() }).from(qrCodePeople).where(eq(qrCodePeople.qrCodeId, code.id))
          if (people!.total >= MAX_PEOPLE) throw new ApiError(400, 'too_many_people', `This QR code is shared with ${MAX_PEOPLE} people already, which is the most it can have.`)
        }
        await tx
          .insert(qrCodePeople)
          .values({ qrCodeId: code.id, userId: actor.userId, role: invite.role })
          .onConflictDoUpdate({ target: [qrCodePeople.qrCodeId, qrCodePeople.userId], set: { role: invite.role } })
        await tx.update(invites).set({ uses: sql`${invites.uses} + 1` }).where(eq(invites.id, invite.id))
        await record(tx, code.id, actor, [{ what: person ? 'role' : 'joined', personId: actor.userId, before: person?.role, after: invite.role }])
        return { qrCodeId: code.id, role: invite.role }
      })
      return c.json(result, 200)
    },
  )

  return app
}
