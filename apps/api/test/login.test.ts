import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { linkCodes, qrCodes } from '../src/db/schema.ts'
import { sha256 } from '../src/lib/crypto.ts'
import { startServer, type TestServer } from './setup.ts'

let t: TestServer
beforeAll(async () => {
  t = await startServer({ RESEND_API_KEY: 're_test', EMAIL_FROM: 'qr@example.com', TWILIO_KEY_SID: 'SK1', TWILIO_KEY_SECRET: 's', TWILIO_VERIFY_SID: 'VA1' })
})
afterAll(() => t.stop())
afterEach(() => vi.unstubAllGlobals())

/** Answers for Resend and Twilio; everything else is real. */
function stubSenders(twilioStatus = 'approved') {
  const real = fetch
  const sent: { url: string; body: string }[] = []
  vi.stubGlobal('fetch', async (input: any, init?: any) => {
    const url = String(input?.url ?? input)
    if (!/resend\.com|twilio\.com/.test(url)) return real(input, init)
    sent.push({ url, body: String(init.body) })
    return Response.json({ status: twilioStatus })
  })
  return sent
}

const link = { type: 'url', data: { url: 'example.com' } }

describe('guests', () => {
  it('make a code with no sign-up, and it lasts 5 days', async () => {
    const guest = t.visitor()
    const { data, error } = await guest.supabase.auth.signInAnonymously()
    expect(error).toBeNull()
    expect(data.user?.is_anonymous).toBe(true)
    const { status, body } = await guest.call('POST', '/v1/qr-codes', link)
    expect(status).toBe(201)
    const days = (Date.parse(body.expiresAt) - Date.now()) / 86_400_000
    expect(days).toBeCloseTo(5, 2)
    expect((await guest.call('GET', '/v1/me')).body).toMatchObject({ guest: true, qrCodes: 1 })
  })

  it('cannot make API keys', async () => {
    const guest = t.visitor()
    await guest.supabase.auth.signInAnonymously()
    expect((await guest.call('POST', '/v1/api-keys', { name: 'x' })).status).toBe(403)
  })
})

describe('keeping codes after signing in', () => {
  async function guestWithExpiredCode() {
    const visitor = t.visitor()
    await visitor.supabase.auth.signInAnonymously()
    const { body } = await visitor.call('POST', '/v1/qr-codes', link)
    await t.db.update(qrCodes).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(qrCodes.id, body.id))
    return { visitor, code: body, guestToken: (await visitor.token())!, guestId: (await visitor.supabase.auth.getUser()).data.user!.id }
  }

  for (const [kind, email] of [['new', 'new@example.com'], ['existing', 'existing@example.com']] as const) {
    it(`moves them to a ${kind} account and switches paused ones back on`, async () => {
      if (kind === 'existing') await t.visitor().signIn(email)
      const { visitor, code, guestToken, guestId } = await guestWithExpiredCode()
      const path = new URL(code.scanUrl).pathname
      expect((await t.scan(path)).status).toBe(410)

      const user = await visitor.signIn(email)
      expect((await visitor.call('POST', '/v1/me/claim-guest', { guestToken })).body).toEqual({ moved: 1 })
      expect((await t.scan(path)).status).toBe(302)
      expect((await visitor.call('GET', `/v1/qr-codes/${code.id}`)).body).toMatchObject({ status: 'active', expiresAt: null })
      expect(user.id).not.toBe(guestId)
      await t.settle()
      expect(await t.fake.find(guestId)).toBeUndefined()
    })
  }

  it('refuses to take codes from a real account', async () => {
    const victim = t.visitor()
    await victim.signIn('victim@example.com')
    await victim.call('POST', '/v1/qr-codes', link)
    const thief = t.visitor()
    await thief.signIn('thief@example.com')
    expect((await thief.call('POST', '/v1/me/claim-guest', { guestToken: await victim.token() })).status).toBe(400)
    expect((await victim.call('GET', '/v1/me')).body.qrCodes).toBe(1)
  })

  it('refuses an old guest token once that guest became a real account', async () => {
    const { guestToken, guestId } = await guestWithExpiredCode()
    await t.fake.sql`update auth.users set is_anonymous = false, email = 'upgraded@example.com' where id = ${guestId}`
    const thief = t.visitor()
    await thief.signIn('thief2@example.com')
    expect((await thief.call('POST', '/v1/me/claim-guest', { guestToken })).status).toBe(400)
  })
})

describe('the auth door', () => {
  const post = (path: string, body: unknown, ip = '198.51.100.1') =>
    fetch(`${t.base}/auth/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body) })

  it('only lets through what sign-in uses', async () => {
    const before = t.fake.requests.length
    expect((await post('/signup', { email: 'a@b.co', password: 'password' })).status).toBe(403)
    expect((await post('/otp', { email: 'a@b.co', create_user: false })).status).toBe(403)
    expect((await post('/token?grant_type=password', { email: 'a@b.co', password: 'x' })).status).toBe(403)
    for (const path of ['/recover', '/magiclink', '/resend', '/invite', '/admin/users', '/admin/generate_link', '/user/../admin/users', '/%61dmin/users']) {
      expect((await post(path, {})).status, path).toBe(404)
    }
    expect((await fetch(`${t.base}/auth/v1/user`, { method: 'PUT', body: '{}' })).status).toBe(404)
    expect(t.fake.requests.length).toBe(before)
  })

  it('limits codes per address and per caller', async () => {
    const statuses = []
    for (let i = 0; i < 7; i++) statuses.push((await post('/otp', { email: 'busy@example.com' }, `198.51.100.${50 + i}`)).status)
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 429])
  })

  it('refreshes and signs out', async () => {
    const user = t.visitor()
    await user.signIn('session@example.com')
    expect((await user.supabase.auth.refreshSession()).error).toBeNull()
    expect((await user.supabase.auth.signOut()).error).toBeNull()
  })

  it('rejects forged, expired and foreign tokens', async () => {
    const user = t.visitor()
    const { id } = await user.signIn('tokens@example.com')
    const expired = await t.fake.token({ id, is_anonymous: false }, { expiresIn: -10 })
    const none = `${btoa('{"alg":"none"}')}.${btoa(JSON.stringify({ sub: id, aud: 'authenticated' }))}.x`
    for (const token of [expired, none, 'qru_nope', 'x']) expect((await user.call('GET', '/v1/me', undefined, token)).status).toBe(401)
  })
})

describe('adding and removing Google', () => {
  it('links it, refuses one that is taken, and keeps the last way in', async () => {
    const auth = (visitor: ReturnType<TestServer['visitor']>) => visitor.supabase.auth
    const user = t.visitor()
    const { id } = await user.signIn('link-google@example.com')
    expect((await auth(user).linkIdentity({ provider: 'google', token: 'g-1|me@gmail.com' })).error).toBeNull()

    const again = t.visitor()
    const { data } = await auth(again).signInWithIdToken({ provider: 'google', token: 'g-1|me@gmail.com' })
    expect(data.user?.id).toBe(id)

    const other = t.visitor()
    await other.signIn('other-google@example.com')
    expect((await auth(other).linkIdentity({ provider: 'google', token: 'g-1|me@gmail.com' })).error?.code).toBe('identity_already_exists')

    const [only] = (await auth(user).getUser()).data.user!.identities!
    expect((await auth(user).unlinkIdentity(only!)).error?.code).toBe('single_identity_not_deletable')
    await auth(user).linkIdentity({ provider: 'apple', token: 'a-1', nonce: 'n' })
    expect((await auth(user).unlinkIdentity(only!)).error).toBeNull()
    expect((await auth(user).getUser()).data.user!.identities!.map((item) => item.provider)).toEqual(['apple'])
  })
})

describe('adding an email or phone', () => {
  const invoke = async (visitor: ReturnType<TestServer['visitor']>, body: Record<string, string>) => {
    const { data, error } = await visitor.supabase.functions.invoke('link-code', { body })
    return error ? { status: (error as any).context.status, ...(await (error as any).context.json()) } : data
  }

  it('sends a code, limits guesses, then turns a guest into an account', async () => {
    const sent = stubSenders()
    const guest = t.visitor()
    const { data } = await guest.supabase.auth.signInAnonymously()
    await guest.call('POST', '/v1/qr-codes', link)
    const target = { channel: 'email', value: 'Linked@Example.com ' }
    expect(await invoke(guest, { action: 'send', ...target })).toEqual({ ok: true })
    const mail = JSON.parse(sent[0]!.body)
    const code = mail.subject.slice(0, 6)
    expect(mail).toMatchObject({ from: '"QR Universe" <qr@example.com>', to: ['linked@example.com'], subject: `${code} is your QR Universe code` })
    const [row] = await t.db.select().from(linkCodes).where(eq(linkCodes.target, 'linked@example.com'))
    expect(row!.codeHash).toBe(sha256(code))

    expect(await invoke(guest, { action: 'verify', ...target, code: code === '000000' ? '111111' : '000000' })).toMatchObject({ error: 'wrong_code' })
    expect(await invoke(guest, { action: 'verify', ...target, code })).toEqual({ ok: true })
    expect(await t.fake.find(data.user!.id)).toMatchObject({ email: 'linked@example.com', is_anonymous: false })
    await guest.supabase.auth.refreshSession()
    expect((await guest.call('GET', '/v1/qr-codes')).body.items[0].expiresAt).toBeNull()
  })

  it('stops after 5 guesses even when they arrive together', async () => {
    stubSenders()
    const guest = t.visitor()
    await guest.supabase.auth.signInAnonymously()
    const target = { channel: 'email', value: 'guess@example.com' }
    await invoke(guest, { action: 'send', ...target })
    const tries = await Promise.all(Array.from({ length: 12 }, () => invoke(guest, { action: 'verify', ...target, code: 'nope' })))
    expect(tries.filter((r) => r.error === 'wrong_code')).toHaveLength(5)
    expect(tries.filter((r) => r.error === 'too_many_attempts')).toHaveLength(7)
  })

  it('only says an address is taken to someone who proved it is theirs', async () => {
    const sent = stubSenders()
    await t.visitor().signIn('taken@example.com')
    const guest = t.visitor()
    await guest.supabase.auth.signInAnonymously()
    const target = { channel: 'email', value: 'taken@example.com' }
    expect(await invoke(guest, { action: 'send', ...target })).toEqual({ ok: true })
    const code = JSON.parse(sent[0]!.body).subject.slice(0, 6)
    expect(await invoke(guest, { action: 'verify', ...target, code })).toMatchObject({ status: 409, error: 'already_used' })
  })

  it('checks phones with Twilio', async () => {
    const sent = stubSenders()
    const guest = t.visitor()
    const { data } = await guest.supabase.auth.signInAnonymously()
    const target = { channel: 'phone', value: '+15551234567' }
    expect(await invoke(guest, { action: 'send', ...target })).toEqual({ ok: true })
    expect(await invoke(guest, { action: 'verify', ...target, code: '123456' })).toEqual({ ok: true })
    expect(sent.map(({ url }) => url.split('/').at(-1))).toEqual(['Verifications', 'VerificationCheck'])
    expect(await t.fake.find(data.user!.id)).toMatchObject({ phone: '15551234567' })
  })

  it('allows 5 sends an hour', async () => {
    stubSenders()
    const guest = t.visitor()
    await guest.supabase.auth.signInAnonymously()
    const results = []
    for (let i = 0; i < 6; i++) results.push(await invoke(guest, { action: 'send', channel: 'email', value: `many${i}@example.com` }))
    expect(results.at(-1)).toMatchObject({ status: 429, error: 'rate_limited' })
  })
})

describe('deleting an account', () => {
  it('needs a recent sign-in, then removes everything', async () => {
    const user = t.visitor()
    const { id } = await user.signIn('leaving@example.com')
    const { body: code } = await user.call('POST', '/v1/qr-codes', link)
    const { body: key } = await user.call('POST', '/v1/api-keys', { name: 'mine' })

    const stale = await t.fake.token({ id, is_anonymous: false }, { signedInAt: Math.floor(Date.now() / 1000) - 3600 })
    expect(await user.call('POST', '/functions/v1/delete-account', {}, stale)).toMatchObject({ status: 403, body: { error: 'reauth_required' } })

    expect((await user.supabase.functions.invoke('delete-account', { body: {} })).data).toEqual({ ok: true, appleRevoked: 'not_linked' })
    expect(await t.fake.find(id)).toBeUndefined()
    expect((await t.scan(new URL(code.scanUrl).pathname)).status).toBe(404)
    expect((await user.call('GET', '/v1/me', undefined, key.key)).status).toBe(401)
  })
})
