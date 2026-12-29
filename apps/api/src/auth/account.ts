import { and, desc, eq, gte, isNotNull, isNull, lt, sql } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import type { Services } from '../context.ts'
import { apiKeys, history, invites, linkCodes, profiles, qrCodePeople, qrCodes } from '../db/schema.ts'
import { sha256, sixDigits } from '../lib/crypto.ts'
import { DAY, HOUR } from '../lib/rate-limit.ts'
import type { AuthUser } from './client.ts'
import { sendCodeEmail, twilio } from './email.ts'
import { hasRecentSignIn, identitySub, revokeApple, verifyApple, verifyGoogle, type AppleBody, type AppleProof } from './providers.ts'

const CODE_MINUTES = 15
const MAX_ATTEMPTS = 5
const SENDS_PER_HOUR = 5
const SENDS_PER_DAY = 10

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000)
const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

/** Codes stop expiring once their owner has a real account. */
export const keepCodes = (db: Services['db'], userId: string) =>
  db.update(qrCodes).set({ expiresAt: null }).where(and(eq(qrCodes.ownerId, userId), isNotNull(qrCodes.expiresAt)))

/** Everything we hold about someone, then the sign-in itself. */
export async function eraseUser({ db, auth }: Services, userId: string) {
  await db.transaction(async (tx) => {
    await tx.delete(qrCodes).where(eq(qrCodes.ownerId, userId)) // scans, history, people and invites go with them
    const left = await tx.delete(qrCodePeople).where(eq(qrCodePeople.userId, userId)).returning()
    // Other people's history stays whole, without saying who this was.
    if (left.length) await tx.insert(history).values(left.map(({ qrCodeId, role }) => ({ qrCodeId, what: 'left' as const, before: role })))
    await tx.update(history).set({ userId: null }).where(eq(history.userId, userId))
    await tx.update(history).set({ personId: null }).where(eq(history.personId, userId))
    await tx.update(invites).set({ createdBy: null }).where(eq(invites.createdBy, userId))
    await tx.delete(profiles).where(eq(profiles.userId, userId))
    await tx.delete(apiKeys).where(eq(apiKeys.userId, userId))
    await tx.delete(linkCodes).where(eq(linkCodes.userId, userId))
  })
  await auth.deleteUser(userId)
}

type Channel = 'email' | 'phone'

type Body = {
  action?: string
  channel?: string
  value?: unknown
  code?: unknown
  apple?: AppleBody
  google?: { idToken?: string }
}

async function readBody(c: Context): Promise<Body> {
  const body: unknown = await c.req.json().catch(() => null)
  return body && typeof body === 'object' ? (body as Body) : {}
}

function normalize(channel: Channel, raw: unknown): string | null {
  const value = String(raw ?? '').trim()
  if (channel === 'email') {
    const email = value.toLowerCase()
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254 ? email : null
  }
  const digits = value.replace(/\D/g, '')
  return value.startsWith('+') && digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null
}

/**
 * /functions/v1: account calls that need more than the auth server. The paths and
 * replies are what supabase.functions.invoke() expects, so the web and mobile
 * apps use one client for everything.
 */
export function accountFunctions(services: Services) {
  const { env, db, auth } = services

  async function send(userId: string, channel: Channel, target: string) {
    await db.delete(linkCodes).where(and(eq(linkCodes.userId, userId), lt(linkCodes.createdAt, ago(DAY))))
    const [sent] = await db
      .select({
        day: sql<number>`count(*)::int`,
        hour: sql<number>`(count(*) filter (where ${linkCodes.createdAt} >= ${ago(HOUR).toISOString()}))::int`,
      })
      .from(linkCodes)
      .where(eq(linkCodes.userId, userId))
    if (sent!.hour >= SENDS_PER_HOUR || sent!.day >= SENDS_PER_DAY) return json(429, { error: 'rate_limited' })

    // A real code goes out even if another account has this address, so the
    // reply never says who has an account.
    const code = channel === 'email' ? sixDigits() : null
    const [row] = await db
      .insert(linkCodes)
      .values({ userId, channel, target, codeHash: code && sha256(code) })
      .returning({ id: linkCodes.id })
    const ok = code ? await sendCodeEmail(env, target, code) : (await twilio(env, 'Verifications', { To: target, Channel: 'sms' })).ok
    if (ok) return json(200, { ok: true })
    await db.delete(linkCodes).where(eq(linkCodes.id, row!.id))
    return json(502, { error: 'send_failed' })
  }

  async function verify(userId: string, channel: Channel, target: string, code: string) {
    const [latest] = await db
      .select()
      .from(linkCodes)
      .where(
        and(
          eq(linkCodes.userId, userId),
          eq(linkCodes.channel, channel),
          eq(linkCodes.target, target),
          isNull(linkCodes.usedAt),
          gte(linkCodes.createdAt, ago(CODE_MINUTES * 60)),
        ),
      )
      .orderBy(desc(linkCodes.createdAt))
      .limit(1)
    if (!latest) return json(400, { error: 'expired' })

    // Count the try first, in one step, so guesses sent together all count.
    const [counted] = await db
      .update(linkCodes)
      .set({ attempts: sql`${linkCodes.attempts} + 1` })
      .where(and(eq(linkCodes.id, latest.id), lt(linkCodes.attempts, MAX_ATTEMPTS), isNull(linkCodes.usedAt)))
      .returning({ id: linkCodes.id })
    if (!counted) return json(400, { error: 'too_many_attempts' })

    let right: boolean
    if (channel === 'email') {
      right = /^\d{6}$/.test(code) && sha256(code) === latest.codeHash
    } else {
      const check = await twilio(env, 'VerificationCheck', { To: target, Code: code })
      right = check.ok && ((await check.json()) as { status?: string }).status === 'approved'
    }
    if (!right) return json(400, { error: 'wrong_code' })
    await db.update(linkCodes).set({ usedAt: new Date() }).where(eq(linkCodes.id, latest.id))

    // They proved it's theirs, so now it's safe to say if it's taken. The auth
    // server only answers "error" for that, so look first. It keeps phones without the +.
    const owner = await db.execute<{ id: string }>(
      channel === 'email'
        ? sql`select id from auth.users where lower(email) = ${target} limit 1`
        : sql`select id from auth.users where phone = ${target.slice(1)} limit 1`,
    )
    if (owner[0] && owner[0].id !== userId) return json(409, { error: 'already_used' })

    await auth.addContact(userId, channel === 'email' ? { email: target } : { phone: target })
    await keepCodes(db, userId)
    return json(200, { ok: true })
  }

  type Vars = { Variables: { user: AuthUser; token: string } }
  return new Hono<Vars>()
    .use('/*', async (c, next) => {
      const token = c.req.header('authorization')?.replace(/^Bearer\s+/i, '') ?? ''
      const user = (await auth.verify(token)) && (await auth.getUser(token))
      if (!user) return json(401, { error: 'unauthorized' })
      c.set('user', user)
      c.set('token', token)
      await next()
    })
    .post('/link-code', async (c) => {
      const user = c.get('user')
      const body = await readBody(c)
      const channel = body.channel === 'email' || body.channel === 'phone' ? body.channel : null
      const target = channel && normalize(channel, body.value)
      if (!channel || !target) return json(400, { error: 'invalid' })
      const ready = channel === 'email' ? env.RESEND_API_KEY && env.EMAIL_FROM : env.TWILIO_VERIFY_SID
      if (!ready) return json(503, { error: 'not_configured' })
      if (channel === 'email' ? user.email : user.phone) return json(400, { error: 'already_linked' })
      if (body.action === 'send') return send(user.id, channel, target)
      if (body.action === 'verify') return verify(user.id, channel, target, String(body.code ?? '').trim())
      return json(400, { error: 'invalid' })
    })
    .post('/revoke-apple', async (c) => {
      const appleSub = identitySub(c.get('user'), 'apple')
      if (!appleSub) return json(200, { appleRevoked: 'not_linked' })
      const body = await readBody(c)
      const proof = body.apple ? await verifyApple(env, body.apple, appleSub).catch(() => null) : null
      if (body.apple && !proof) return json(400, { error: 'wrong_apple_id' })
      return json(200, { appleRevoked: await revokeApple(env, proof, true) })
    })
    .post('/delete-account', async (c) => {
      const user = c.get('user')
      const body = await readBody(c)
      const appleSub = identitySub(user, 'apple')
      const googleSub = identitySub(user, 'google')
      let appleProof: AppleProof | null = null
      let googleOk = false
      try {
        if (body.apple && appleSub) appleProof = await verifyApple(env, body.apple, appleSub)
        if (body.google && googleSub) googleOk = await verifyGoogle(env, body.google, googleSub)
      } catch {
        // A bad token is the same as none.
      }
      // Guests have nothing to sign in with again.
      if (!user.is_anonymous && !appleProof && !googleOk && !hasRecentSignIn(c.get('token'))) {
        return json(403, { error: 'reauth_required' })
      }
      const appleRevoked = await revokeApple(env, appleProof, !!appleSub)
      try {
        await eraseUser(services, user.id)
      } catch (error) {
        console.error('delete-account failed', error)
        return json(500, { error: 'delete_failed' })
      }
      return json(200, { ok: true, appleRevoked })
    })
}
