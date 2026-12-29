import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cleanUp } from '../src/cleanup.ts'
import { blockedHosts, qrCodes, reports, scans } from '../src/db/schema.ts'
import { startServer, type TestServer } from './setup.ts'

let t: TestServer
let user: ReturnType<TestServer['visitor']>
beforeAll(async () => {
  t = await startServer()
  user = t.visitor()
  await user.signIn('owner@example.com')
})
afterAll(() => t.stop())

const create = async (body: unknown) => {
  const res = await user.call('POST', '/v1/qr-codes', body)
  expect(res.status, res.text).toBe(201)
  return res.body
}
const pathOf = (code: { scanUrl: string }) => new URL(code.scanUrl).pathname

describe('editing after printing', () => {
  it('sends the same printed code to the new link', async () => {
    const code = await create({ type: 'url', data: { url: 'example.com/old' } })
    expect(code).toMatchObject({ name: 'example.com', dynamic: true, expiresAt: null, warnings: [], content: code.scanUrl })
    expect(code.scanUrl).toMatch(/^https:\/\/qr\.example\/r\/[2-9a-z]{7}$/)
    expect((await t.scan(pathOf(code))).headers.get('location')).toBe('https://example.com/old')

    const edited = await user.call('PATCH', `/v1/qr-codes/${code.id}`, { data: { url: 'https://example.com/new' }, style: { dots: 'circle' } })
    expect(edited.body).toMatchObject({ scanUrl: code.scanUrl, style: { dots: 'circle', foreground: '#000000' } })
    const res = await t.scan(pathOf(code))
    expect(res.headers.get('location')).toBe('https://example.com/new')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('will not edit Wi-Fi codes, because the details are in the picture', async () => {
    const wifi = await create({ type: 'wifi', data: { ssid: 'Cafe', password: 'espresso' } })
    expect(wifi).toMatchObject({ dynamic: false, scanUrl: null, content: 'WIFI:T:WPA;S:Cafe;P:espresso;;' })
    expect(await user.call('PATCH', `/v1/qr-codes/${wifi.id}`, { data: { ssid: 'New' } })).toMatchObject({ status: 400, body: { error: { code: 'not_editable' } } })
    const [row] = await t.db.select().from(qrCodes).where(eq(qrCodes.id, wifi.id))
    expect((await t.scan(`/r/${row!.shortCode}`)).status).toBe(404) // never hand out the password
  })

  it('changes the type of the same printed code, and keeps its scans', async () => {
    const code = await create({ type: 'url', data: { url: 'example.com' } })
    await t.scan(pathOf(code))
    await t.settle()
    const patch = (body: unknown) => user.call('PATCH', `/v1/qr-codes/${code.id}`, body)

    const app = await patch({ type: 'app_store', data: { appStoreUrl: 'apps.apple.com/app/id1', fallbackUrl: 'example.com' } })
    expect(app.body).toMatchObject({ type: 'app_store', name: 'example.com', scanUrl: code.scanUrl, content: code.content, scanCount: 1 })
    expect(app.body.data).toEqual({ appStoreUrl: 'https://apps.apple.com/app/id1', fallbackUrl: 'https://example.com/' })
    expect((await t.scan(pathOf(code), { 'user-agent': 'iPhone Safari' })).headers.get('location')).toBe('https://apps.apple.com/app/id1')

    expect((await patch({ type: 'contact', data: { firstName: 'Ada' } })).body).toMatchObject({ type: 'contact', data: { firstName: 'Ada' } })
    expect((await t.scan(pathOf(code))).headers.get('content-type')).toContain('text/vcard')

    expect((await patch({ type: 'url', data: { url: 'example.com/back' } })).status).toBe(200)
    expect((await t.scan(pathOf(code))).headers.get('location')).toBe('https://example.com/back')
  })

  it('refuses a new type without the right data, and leaves the code alone', async () => {
    await t.db.insert(blockedHosts).values({ host: 'bad-app.example' })
    const code = await create({ type: 'url', data: { url: 'example.com' } })
    for (const [body, error] of [
      [{ type: 'app_store' }, 'invalid'],
      [{ type: 'contact', data: { url: 'example.com' } }, 'invalid'],
      [{ type: 'app_store', data: {} }, 'invalid'],
      [{ type: 'app_store', data: { playStoreUrl: 'bad-app.example' } }, 'blocked_link'],
      [{ type: 'wifi', data: { ssid: 'Cafe', password: 'espresso' } }, 'not_editable'],
    ] as const) {
      expect(await user.call('PATCH', `/v1/qr-codes/${code.id}`, body)).toMatchObject({ status: 400, body: { error: { code: error } } })
    }
    expect((await user.call('GET', `/v1/qr-codes/${code.id}`)).body).toEqual(code)
    // Sending the type it already has is fine.
    expect((await user.call('PATCH', `/v1/qr-codes/${code.id}`, { type: 'url', name: 'Menu' })).body).toMatchObject({ type: 'url', name: 'Menu', data: code.data })

    const wifi = await create({ type: 'wifi', data: { ssid: 'Cafe', password: 'espresso' } })
    expect((await user.call('PATCH', `/v1/qr-codes/${wifi.id}`, { type: 'url', data: { url: 'example.com' } })).body.error.code).toBe('not_editable')
  })
})

describe('scanning', () => {
  it('picks the store for the phone', async () => {
    const code = await create({ type: 'app_store', data: { appStoreUrl: 'https://apps.apple.com/app/id1', playStoreUrl: 'https://play.google.com/x' } })
    const to = async (ua: string) => (await t.scan(pathOf(code), { 'user-agent': ua })).headers.get('location')
    expect(await to('iPhone Safari')).toBe('https://apps.apple.com/app/id1')
    expect(await to('Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile')).toBe('https://play.google.com/x')
    expect(await to('Mozilla/5.0 (Windows NT 10.0) Chrome/140')).toBe('https://apps.apple.com/app/id1')
  })

  it('hands over a contact card', async () => {
    const res = await t.scan(pathOf(await create({ type: 'contact', data: { firstName: 'Ada', phone: '+1 555 0100' } })))
    expect(res.headers.get('content-type')).toContain('text/vcard')
    expect(await res.text()).toContain('TEL;TYPE=CELL:+1 555 0100')
  })

  it('counts people, not bots or previews, and never stores an IP address', async () => {
    const code = await create({ type: 'url', data: { url: 'example.com' } })
    const place = { 'x-vercel-ip-country': 'US', 'x-vercel-ip-city': 'Salt%20Lake%20City' }
    await t.scan(pathOf(code), place)
    await t.scan(pathOf(code).toUpperCase().replace('/R/', '/r/'), { ...place, 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0 Safari/537.36 Edg/140.0' })
    await t.scan(pathOf(code), { 'user-agent': 'Slackbot-LinkExpanding 1.0' })
    await t.scan(pathOf(code), {}, 'HEAD')
    await t.settle()

    const { body } = await user.call('GET', `/v1/qr-codes/${code.id}/stats?days=7&timezone=America/Denver`)
    expect(body).toMatchObject({
      total: 2, countries: [{ name: 'US', scans: 2 }], cities: [{ name: 'Salt Lake City', scans: 2 }],
      devices: [{ name: 'desktop', scans: 1 }, { name: 'mobile', scans: 1 }], browsers: [{ name: 'Edge', scans: 1 }, { name: 'Safari', scans: 1 }],
    })
    expect(body.days).toHaveLength(7)
    expect(body.days.at(-1)).toEqual({ date: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver' }).format(), scans: 2 })
    expect(body.hours).toHaveLength(24)
    expect((await user.call('GET', `/v1/qr-codes/${code.id}`)).body.scanCount).toBe(2)
    const [row] = await t.db.select().from(scans).where(eq(scans.qrCodeId, code.id)).limit(1)
    expect(Object.keys(row!)).not.toContain('ip')
    expect((await user.call('GET', `/v1/qr-codes/${code.id}/stats?timezone=Mars/Base`)).status).toBe(400)
  })

  it('keeps codes from the old site working', async () => {
    const code = await create({ type: 'url', data: { url: 'example.com/legacy' } })
    const legacyId = '3f2b8f0e-6a55-4f0e-9c53-0d6d2f1f9a11'
    await t.db.update(qrCodes).set({ legacyId }).where(eq(qrCodes.id, code.id))
    expect((await t.scan(`/api/scan/${legacyId}`)).headers.get('location')).toBe('https://example.com/legacy')
    expect((await t.scan('/api/scan/------------------------------------')).status).toBe(404)
    expect((await t.scan('/r/zzzzzzz')).status).toBe(404)
  })

  it('takes reports', async () => {
    const code = await create({ type: 'url', data: { url: 'example.com/phish' } })
    const res = await fetch(`${t.base}${pathOf(code)}/report`, { method: 'POST', body: new URLSearchParams({ reason: 'Fake login page' }) })
    expect(res.status).toBe(200)
    expect(await t.db.select().from(reports)).toMatchObject([{ reason: 'Fake login page', destination: 'https://example.com/phish' }])
  })
})

describe('what gets refused', () => {
  it.each(['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'https://user:pw@example.com', 'localhost', '', 'https://qr.example/r/abc'])('link %j', async (url) => {
    expect((await user.call('POST', '/v1/qr-codes', { type: 'url', data: { url } })).status).toBe(400)
  })

  it('blocked sites and their subdomains, when creating and editing', async () => {
    await t.db.insert(blockedHosts).values({ host: 'evil.example' })
    expect((await user.call('POST', '/v1/qr-codes', { type: 'url', data: { url: 'https://login.evil.example/x' } })).body.error.code).toBe('blocked_link')
    const code = await create({ type: 'url', data: { url: 'example.com' } })
    expect((await user.call('PATCH', `/v1/qr-codes/${code.id}`, { data: { url: 'evil.example' } })).body.error.code).toBe('blocked_link')
  })

  it.each([
    [{ foreground: 'red' }], [{ foreground: '"/><script>' }], [{ logo: 'https://evil.example/x.png' }],
    [{ logo: `data:image/png;base64,${btoa('<svg onload=alert(1)>')}` }], [{ logo: `data:image/png;base64,iVBORw0KGgo${'A'.repeat(210_000)}` }], [{ sparkle: true }],
  ])('style %#', async (style) => {
    expect((await user.call('POST', '/v1/qr-codes', { type: 'url', data: { url: 'example.com' }, style })).status).toBe(400)
  })

  it('other people’s codes', async () => {
    const code = await create({ type: 'url', data: { url: 'example.com' } })
    const other = t.visitor()
    await other.signIn('other@example.com')
    for (const [method, suffix, body] of [['GET', ''], ['PATCH', '', { name: 'x' }], ['DELETE', ''], ['GET', '/image'], ['GET', '/stats']] as const) {
      expect((await other.call(method, `/v1/qr-codes/${code.id}${suffix}`, body)).status).toBe(404)
    }
    expect((await other.call('GET', '/v1/qr-codes')).body.items).toEqual([])
    expect((await t.visitor().call('GET', '/v1/qr-codes')).status).toBe(401)
  })
})

it('pages through a list without gaps or repeats', async () => {
  const lister = t.visitor()
  await lister.signIn('lister@example.com')
  await Promise.all(Array.from({ length: 7 }, (_, i) => lister.call('POST', '/v1/qr-codes', { type: 'url', data: { url: 'example.com' }, name: `n${i}` })))
  const seen: string[] = []
  let cursor = ''
  do {
    const { body } = await lister.call('GET', `/v1/qr-codes?limit=3${cursor && `&cursor=${cursor}`}`)
    seen.push(...body.items.map((item: any) => item.name))
    cursor = body.nextCursor
  } while (cursor)
  expect(seen.sort()).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6'])
})

it('downloads the picture', async () => {
  const code = await create({ type: 'url', data: { url: 'example.com' } })
  const svg = await user.call('GET', `/v1/qr-codes/${code.id}/image`)
  expect(svg.headers.get('content-type')).toContain('image/svg+xml')
  const png = await fetch(`${t.base}/v1/qr-codes/${code.id}/image?format=png&size=300`, { headers: { authorization: `Bearer ${await user.token()}` } })
  const bytes = Buffer.from(await png.arrayBuffer())
  expect(bytes.subarray(1, 4).toString()).toBe('PNG')
  expect(bytes.readUInt32BE(16)).toBe(300)
})

describe('API keys', () => {
  it('manage codes but not the account', async () => {
    const { body: write } = await user.call('POST', '/v1/api-keys', { name: 'Zapier' })
    const { body: read } = await user.call('POST', '/v1/api-keys', { name: 'Dashboard', access: 'read' })
    expect(write.key).toMatch(/^qru_.{32}$/)
    const make = { type: 'url', data: { url: 'example.com' } }
    const anyone = t.visitor()
    expect((await anyone.call('POST', '/v1/qr-codes', make, write.key)).status).toBe(201)
    expect((await anyone.call('GET', '/v1/qr-codes', undefined, read.key)).status).toBe(200)
    expect((await anyone.call('POST', '/v1/qr-codes', make, read.key)).status).toBe(403)
    expect((await anyone.call('GET', '/v1/api-keys', undefined, write.key)).status).toBe(403)
    expect((await anyone.call('POST', '/v1/me/claim-guest', { guestToken: 'x' }, write.key)).status).toBe(403)
    expect((await anyone.call('POST', '/functions/v1/delete-account', {}, write.key)).status).toBe(401)

    const list = await user.call('GET', '/v1/api-keys')
    expect(list.text).not.toContain(write.key)
    expect(list.body.items.find((k: any) => k.id === write.id).lastUsedAt).not.toBeNull()
    await user.call('DELETE', `/v1/api-keys/${write.id}`)
    expect((await anyone.call('GET', '/v1/qr-codes', undefined, write.key)).status).toBe(401)
  })
})

it('cleans up guest codes 25 days after they pause, and their guests', async () => {
  const guest = t.visitor()
  const { data } = await guest.supabase.auth.signInAnonymously()
  const make = async (daysAgo: number) => {
    const { body } = await guest.call('POST', '/v1/qr-codes', { type: 'url', data: { url: 'example.com' } })
    await t.db.update(qrCodes).set({ expiresAt: new Date(Date.now() - daysAgo * 86_400_000) }).where(eq(qrCodes.id, body.id))
    return body.id
  }
  const [paused, gone] = [await make(24), await make(26)]
  expect(await cleanUp(t.services)).toEqual({ qrCodes: 1, guests: 0 })
  expect((await guest.call('GET', `/v1/qr-codes/${gone}`)).status).toBe(404)
  expect((await guest.call('GET', `/v1/qr-codes/${paused}`)).body.status).toBe('expired')

  await t.db.update(qrCodes).set({ expiresAt: new Date(0) }).where(eq(qrCodes.id, paused))
  expect(await cleanUp(t.services)).toEqual({ qrCodes: 1, guests: 1 })
  expect(await t.fake.find(data.user!.id)).toBeUndefined()

  expect((await fetch(`${t.base}/internal/cleanup`, { method: 'POST' })).status).toBe(401)
  expect((await fetch(`${t.base}/internal/cleanup`, { headers: { authorization: 'Bearer cron-secret-for-tests' } })).status).toBe(200)
})

it('documents every endpoint', async () => {
  const spec = (await (await fetch(`${t.base}/openapi.json`)).json()) as any
  expect(Object.keys(spec.paths).sort()).toEqual([
    '/v1/api-keys', '/v1/api-keys/{id}', '/v1/invites/{token}', '/v1/invites/{token}/accept', '/v1/me', '/v1/me/claim-guest',
    '/v1/qr-codes', '/v1/qr-codes/{id}', '/v1/qr-codes/{id}/history', '/v1/qr-codes/{id}/image', '/v1/qr-codes/{id}/invites', '/v1/qr-codes/{id}/invites/{inviteId}',
    '/v1/qr-codes/{id}/people', '/v1/qr-codes/{id}/people/{personId}', '/v1/qr-codes/{id}/stats',
  ])
  expect((await fetch(`${t.base}/docs`)).headers.get('content-type')).toContain('text/html')
})
