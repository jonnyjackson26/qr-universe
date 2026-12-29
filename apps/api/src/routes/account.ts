import { createRoute, z } from '@hono/zod-openapi'
import { and, count, countDistinct, desc, eq } from 'drizzle-orm'
import { keepCodes } from '../auth/account.ts'
import { ApiError, type Actor, type Services } from '../context.ts'
import { apiKeys, history, profiles, qrCodePeople, qrCodes } from '../db/schema.ts'
import { newApiKey, sha256 } from '../lib/crypto.ts'
import { errors, json, router, security, sessionOnly, sessionOnlySecurity, signedIn } from './shared.ts'

const MAX_KEYS = 20

const Me = z
  .object({
    id: z.uuid(),
    guest: z.boolean(),
    name: z.string().nullable().openapi({ description: 'What people see when you share a QR code or join one. Null until you pick it.' }),
    qrCodes: z.number().int().openapi({ description: 'How many you own' }),
    shared: z.number().int().openapi({ description: 'How many of those are shared with other people' }),
  })
  .openapi('Me')

const ApiKey = z
  .object({
    id: z.uuid(),
    name: z.string(),
    prefix: z.string().openapi({ example: 'qru_h3Jk' }),
    access: z.enum(['read', 'write']),
    lastUsedAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
  })
  .openapi('ApiKey')

const presentKey = (row: typeof apiKeys.$inferSelect): z.input<typeof ApiKey> => ({
  id: row.id,
  name: row.name,
  prefix: row.prefix,
  access: row.access,
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
})

export function meRoutes(services: Services) {
  const { db, auth } = services
  const app = router()
  app.use('/*', signedIn(services))

  async function me({ userId, guest }: Actor): Promise<z.input<typeof Me>> {
    const [[mine], [shared], [profile]] = await Promise.all([
      db.select({ total: count() }).from(qrCodes).where(eq(qrCodes.ownerId, userId)),
      db.select({ total: countDistinct(qrCodes.id) }).from(qrCodes).innerJoin(qrCodePeople, eq(qrCodePeople.qrCodeId, qrCodes.id)).where(eq(qrCodes.ownerId, userId)),
      db.select().from(profiles).where(eq(profiles.userId, userId)),
    ])
    return { id: userId, guest, name: profile?.name ?? null, qrCodes: mine!.total, shared: shared!.total }
  }

  app.openapi(
    createRoute({
      method: 'get', path: '/', tags: ['Account'], security, summary: 'Who this sign-in or API key belongs to',
      responses: { 200: json(Me, 'You'), 401: errors[401] },
    }),
    async (c) => {
      const actor = c.get('actor')
      // Covers accounts that stopped being guests without us seeing it.
      if (!actor.guest) await keepCodes(db, actor.userId)
      return c.json(await me(actor), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'patch', path: '/', tags: ['Account'], security, summary: 'Change your name',
      description: 'People see it on the QR codes you share with them. You need one before you can share or join.',
      request: { body: { required: true, content: { 'application/json': { schema: z.strictObject({ name: z.string().trim().min(1, 'Enter a name').max(60).regex(/^\P{Cc}+$/u, 'Use one line of text') }) } } } },
      responses: { 200: json(Me, 'Saved'), 400: errors[400], 401: errors[401], 403: errors[403] },
    }),
    async (c) => {
      const actor = c.get('actor')
      if (actor.guest) throw new ApiError(403, 'guest', 'Sign up to share QR codes.')
      const { name } = c.req.valid('json')
      await db.insert(profiles).values({ userId: actor.userId, name }).onConflictDoUpdate({ target: profiles.userId, set: { name } })
      return c.json(await me(actor), 200)
    },
  )

  app.use('/claim-guest', sessionOnly)
  app.openapi(
    createRoute({
      method: 'post', path: '/claim-guest', tags: ['Account'], security: sessionOnlySecurity,
      summary: 'Keep the codes you made as a guest',
      description: 'Call this right after signing in, with the guest session you had before. Works for new and existing accounts. The codes move here, stop expiring, and paused ones start working again.',
      request: { body: { required: true, content: { 'application/json': { schema: z.strictObject({ guestToken: z.string().max(8192) }) } } } },
      responses: { 200: json(z.object({ moved: z.number().int() }), 'Moved'), 400: errors[400], 401: errors[401], 403: errors[403] },
    }),
    async (c) => {
      const actor = c.get('actor')
      if (actor.guest) throw new ApiError(403, 'guest', 'Sign in to an account first.')
      // Holding the guest's own session is the proof that the codes are yours.
      const guest = await auth.verify(c.req.valid('json').guestToken)
      if (!guest || guest.is_anonymous !== true) throw new ApiError(400, 'invalid_guest', 'That guest session is not valid.')
      if (guest.sub === actor.userId) {
        await keepCodes(db, actor.userId)
        return c.json({ moved: 0 }, 200)
      }
      // The token may be from before the guest became a real account. Never take codes from one.
      const current = await auth.getUserById(guest.sub)
      if (current && !current.is_anonymous) throw new ApiError(400, 'invalid_guest', 'That guest session is not valid.')
      const moved = await db.transaction(async (tx) => {
        await tx.update(history).set({ userId: actor.userId }).where(eq(history.userId, guest.sub))
        return tx.update(qrCodes).set({ ownerId: actor.userId, expiresAt: null }).where(eq(qrCodes.ownerId, guest.sub)).returning({ id: qrCodes.id })
      })
      services.later(auth.deleteUser(guest.sub))
      return c.json({ moved: moved.length }, 200)
    },
  )
  return app
}

export function apiKeyRoutes(services: Services) {
  const { db } = services
  const app = router()
  app.use('/*', signedIn(services), sessionOnly)

  app.openapi(
    createRoute({
      method: 'get', path: '/', tags: ['API keys'], security: sessionOnlySecurity, summary: 'List your API keys',
      responses: { 200: json(z.object({ items: z.array(ApiKey) }), 'Your keys'), 401: errors[401], 403: errors[403] },
    }),
    async (c) => {
      const rows = await db.select().from(apiKeys).where(eq(apiKeys.userId, c.get('actor').userId)).orderBy(desc(apiKeys.createdAt))
      return c.json({ items: rows.map(presentKey) }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post', path: '/', tags: ['API keys'], security: sessionOnlySecurity,
      summary: 'Create an API key', description: 'The key is shown once. We only keep a fingerprint of it.',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: z.strictObject({ name: z.string().trim().min(1).max(80), access: z.enum(['read', 'write']).default('write') }) } },
        },
      },
      responses: { 201: json(ApiKey.extend({ key: z.string().openapi({ example: 'qru_...' }) }), 'Copy the key now'), 400: errors[400], 401: errors[401], 403: errors[403] },
    }),
    async (c) => {
      const actor = c.get('actor')
      if (actor.guest) throw new ApiError(403, 'guest', 'Sign up to create API keys.')
      const [row] = await db.select({ total: count() }).from(apiKeys).where(eq(apiKeys.userId, actor.userId))
      if (row!.total >= MAX_KEYS) throw new ApiError(400, 'too_many_keys', `You can have ${MAX_KEYS} keys. Delete one first.`)
      const key = newApiKey()
      const [saved] = await db.insert(apiKeys).values({ ...c.req.valid('json'), userId: actor.userId, prefix: key.slice(0, 8), keyHash: sha256(key) }).returning()
      return c.json({ ...presentKey(saved!), key }, 201)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete', path: '/{id}', tags: ['API keys'], security: sessionOnlySecurity, summary: 'Delete an API key',
      description: 'It stops working right away.',
      request: { params: z.object({ id: z.uuid() }) },
      responses: { 204: { description: 'Deleted' }, 401: errors[401], 403: errors[403], 404: errors[404] },
    }),
    async (c) => {
      const gone = await db.delete(apiKeys).where(and(eq(apiKeys.id, c.req.valid('param').id), eq(apiKeys.userId, c.get('actor').userId))).returning({ id: apiKeys.id })
      if (!gone.length) throw new ApiError(404, 'not_found', 'There is no API key with that ID.')
      return c.body(null, 204)
    },
  )
  return app
}
