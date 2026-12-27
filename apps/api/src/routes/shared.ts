import { OpenAPIHono, z } from '@hono/zod-openapi'
import { createMiddleware } from 'hono/factory'
import { eq } from 'drizzle-orm'
import { ApiError, type Actor, type AppEnv, type Services } from '../context.ts'
import { apiKeys } from '../db/schema.ts'
import { sha256 } from '../lib/crypto.ts'

export const ErrorBody = z
  .object({ error: z.object({ code: z.string().openapi({ example: 'not_found' }), message: z.string() }) })
  .openapi('Error')

const describe = (description: string) => ({ description, content: { 'application/json': { schema: ErrorBody } } })
export const errors = {
  400: describe('Something in the request is not valid'),
  401: describe('Missing or invalid sign-in or API key'),
  403: describe('Not allowed with this sign-in or API key'),
  404: describe('Not found, or not shared with you'),
  410: describe('This link was turned off, ran out or expired'),
  429: describe('Too many requests'),
}

export const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
})

export const security: Record<string, string[]>[] = [{ apiKey: [] }, { session: [] }]
export const sessionOnlySecurity: Record<string, string[]>[] = [{ session: [] }]

/** A router whose validation errors read like every other error. */
export const router = () =>
  new OpenAPIHono<AppEnv>({
    defaultHook: (result) => {
      if (result.success) return
      const issue = result.error.issues[0]
      const where = issue?.path.join('.')
      throw new ApiError(400, 'invalid', `${where ? `${where}: ` : ''}${issue?.message ?? 'Invalid request'}`)
    },
  })

export async function identify({ db, auth }: Services, header: string | undefined): Promise<Actor | null> {
  const token = header?.match(/^Bearer\s+(\S+)$/i)?.[1]
  if (!token) return null
  if (!token.startsWith('qru_')) {
    const claims = await auth.verify(token)
    return claims && { userId: claims.sub, guest: claims.is_anonymous === true, via: 'session', access: 'write' }
  }
  const [key] = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, sha256(token)))
  if (!key) return null
  // Once an hour is plenty for "last used".
  if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > 3_600_000) {
    await db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, key.id))
  }
  return { userId: key.userId, guest: false, via: 'key', access: key.access }
}

export const signedIn = (services: Services) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const actor = await identify(services, c.req.header('authorization'))
    if (!actor) throw new ApiError(401, 'unauthorized', 'Sign in or send a valid API key.')
    if (actor.access === 'read' && !['GET', 'HEAD'].includes(c.req.method)) {
      throw new ApiError(403, 'read_only', 'This API key can only read.')
    }
    c.set('actor', actor)
    await next()
  })

export const sessionOnly = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get('actor').via !== 'session') throw new ApiError(403, 'session_required', 'API keys cannot do this. Sign in instead.')
  await next()
})
