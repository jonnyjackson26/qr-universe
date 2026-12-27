import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { cleanUp } from '../src/cleanup.ts'
import { invites, profiles, qrCodePeople, qrCodes } from '../src/db/schema.ts'
import { startServer, type TestServer } from './setup.ts'

type Visitor = ReturnType<TestServer['visitor']> & { id: string }

let t: TestServer
let owner: Visitor, viewer: Visitor, editor: Visitor, admin: Visitor, stranger: Visitor, guest: ReturnType<TestServer['visitor']>
let id: string

async function person(name: string): Promise<Visitor> {
  const visitor = t.visitor()
  const user = await visitor.signIn(`${name.toLowerCase()}@example.com`)
  expect((await visitor.call('PATCH', '/v1/me', { name })).body).toMatchObject({ id: user.id, name })
  return Object.assign(visitor, { id: user.id })
}
const invite = async (body: object = {}, by: Visitor = owner) => {
  const res = await by.call('POST', `/v1/qr-codes/${id}/invites`, body)
  expect(res.status, res.text).toBe(201)
  return { ...res.body, token: res.body.url.split('/join/')[1] as string }
}
const accept = (who: { call: Visitor['call'] }, token: string, as?: string) => who.call('POST', `/v1/invites/${token}/accept`, undefined, as)
const code = (path = '') => `/v1/qr-codes/${id}${path}`

beforeAll(async () => {
  t = await startServer({ APP_LINKS_IOS: 'TEAM.com.example', APP_LINKS_ANDROID: 'com.example=AA:BB,com.example=CC:DD' })
  owner = await person('Olive')
  viewer = await person('Vic')
  editor = await person('Eddie')
  admin = await person('Ada')
  stranger = await person('Stan')
  guest = t.visitor()
  await guest.supabase.auth.signInAnonymously()
}, 30_000)
afterAll(() => t.stop())

/** A new QR code with one person in every role. */
beforeEach(async () => {
  id = (await owner.call('POST', '/v1/qr-codes', { type: 'url', name: 'Menu', data: { url: 'example.com' } })).body.id
  await t.db.insert(qrCodePeople).values([
    { qrCodeId: id, userId: viewer.id, role: 'viewer' },
    { qrCodeId: id, userId: editor.id, role: 'editor' },
    { qrCodeId: id, userId: admin.id, role: 'admin' },
  ])
})

describe('what each role may do', () => {
  const tries: [what: string, method: string, path: () => string, body: unknown, statuses: [viewer: number, editor: number, admin: number, owner: number]][] = [
    ['look', 'GET', () => code(), undefined, [200, 200, 200, 200]],
    ['download', 'GET', () => code('/image'), undefined, [200, 200, 200, 200]],
    ['see scans', 'GET', () => code('/stats'), undefined, [200, 200, 200, 200]],
    ['see people', 'GET', () => code('/people'), undefined, [200, 200, 200, 200]],
    ['edit', 'PATCH', () => code(), { name: 'New' }, [403, 200, 200, 200]],
    ['change the type', 'PATCH', () => code(), { type: 'contact', data: { firstName: 'Ada' } }, [403, 200, 200, 200]],
    ['see links', 'GET', () => code('/invites'), undefined, [403, 403, 200, 200]],
    ['make links', 'POST', () => code('/invites'), {}, [403, 403, 201, 201]],
    ['turn off links', 'DELETE', () => code('/invites'), undefined, [403, 403, 204, 204]],
    ['change roles', 'PATCH', () => code(`/people/${viewer.id}`), { role: 'viewer' }, [403, 403, 204, 204]],
  ]
  it.each(tries)('%s', async (_what, method, path, body, statuses) => {
    for (const [index, who] of [viewer, editor, admin, owner].entries()) {
      expect((await who.call(method, path(), body)).status, `person ${index}`).toBe(statuses[index])
    }
    for (const who of [stranger, guest]) expect((await who.call(method, path(), body)).status).toBe(404)
  })

  it('only lets the owner delete it', async () => {
    for (const who of [viewer, editor, admin]) expect(await who.call('DELETE', code())).toMatchObject({ status: 403, body: { error: { code: 'role' } } })
    expect((await stranger.call('DELETE', code())).status).toBe(404)
    expect((await owner.call('DELETE', code())).status).toBe(204)
    expect(await t.db.select().from(qrCodePeople).where(eq(qrCodePeople.qrCodeId, id))).toEqual([])
    expect((await viewer.call('GET', code())).status).toBe(404)
  })

  it('lets admins manage other admins, but never the owner', async () => {
    expect((await admin.call('PATCH', code(`/people/${editor.id}`), { role: 'admin' })).status).toBe(204)
    expect((await editor.call('PATCH', code(`/people/${admin.id}`), { role: 'viewer' })).status).toBe(204)
    expect((await editor.call('PATCH', code(`/people/${owner.id}`), { role: 'viewer' })).status).toBe(400)
    expect((await editor.call('DELETE', code(`/people/${owner.id}`))).status).toBe(400)
    expect((await editor.call('PATCH', code(`/people/${stranger.id}`), { role: 'viewer' })).status).toBe(404)
    expect((await editor.call('PATCH', code(`/people/${viewer.id}`), { role: 'owner' })).status).toBe(400)
  })

  it('lets people leave, but only remove others as an admin', async () => {
    expect((await viewer.call('DELETE', code(`/people/${editor.id}`))).status).toBe(403)
    expect((await viewer.call('DELETE', code(`/people/${viewer.id}`))).status).toBe(204)
    expect((await viewer.call('GET', code())).status).toBe(404)
    expect((await owner.call('DELETE', code(`/people/${owner.id}`))).status).toBe(400)
    expect((await admin.call('DELETE', code(`/people/${editor.id}`))).status).toBe(204)
    expect((await editor.call('PATCH', code(), { name: 'Late' })).status).toBe(404)
  })
})

it('lists shared QR codes next to your own, page by page', async () => {
  const reader = await person('Rae')
  await t.db.insert(qrCodePeople).values({ qrCodeId: id, userId: reader.id, role: 'viewer' })
  await reader.call('POST', '/v1/qr-codes', { type: 'url', name: 'Mine', data: { url: 'example.com' } })
  const first = (await reader.call('GET', '/v1/qr-codes?limit=1')).body
  expect(first.items).toMatchObject([{ name: 'Mine', role: 'owner', ownerName: 'Rae', people: 0 }])
  const second = (await reader.call('GET', `/v1/qr-codes?limit=1&cursor=${first.nextCursor}`)).body
  expect(second).toMatchObject({ items: [{ id, name: 'Menu', role: 'viewer', ownerName: 'Olive', people: 4 }], nextCursor: null })
})

it('shows everyone names and roles, and nothing private', async () => {
  const { body, text } = await viewer.call('GET', code('/people'))
  expect(body.items).toHaveLength(4)
  expect(body.items[0]).toEqual({ id: owner.id, name: 'Olive', role: 'owner', you: false })
  expect(body.items).toContainEqual({ id: viewer.id, name: 'Vic', role: 'viewer', you: true })
  expect(text).not.toContain('@example.com')
})

describe('invite links', () => {
  it('defaults to any number of viewers for 7 days', async () => {
    const made = await invite()
    expect(made).toMatchObject({ role: 'viewer', maxUses: null, uses: 0 })
    expect(made.url).toMatch(/^https:\/\/qr\.example\/join\/[\w-]{24}$/)
    expect((Date.parse(made.expiresAt) - Date.now()) / 86_400_000).toBeCloseTo(7, 2)
    expect((await invite({ expiresInDays: null })).expiresAt).toBeNull()
  })

  it('shows what it is for before joining, and joins only when asked', async () => {
    const { token } = await invite({ role: 'editor' }, admin)
    const seen = await fetch(`${t.base}/v1/invites/${token}`)
    expect(await seen.json()).toEqual({ qrCode: { id, name: 'Menu' }, role: 'editor', invitedBy: 'Ada', yourRole: null })
    expect((await stranger.call('GET', `/v1/invites/${token}`)).body.yourRole).toBeNull()
    expect((await stranger.call('GET', code())).status).toBe(404)
    expect((await accept(stranger, token)).body).toEqual({ qrCodeId: id, role: 'editor' })
    expect((await stranger.call('GET', `/v1/invites/${token}`)).body.yourRole).toBe('editor')
    expect((await stranger.call('PATCH', code(), { name: 'Hi' })).body).toMatchObject({ name: 'Hi', role: 'editor' })
  })

  it('never makes admins, and never lowers a role', async () => {
    expect((await owner.call('POST', code('/invites'), { role: 'admin' })).status).toBe(400)
    const view = await invite()
    const edit = await invite({ role: 'editor' })
    expect((await accept(owner, view.token)).body.role).toBe('owner')
    expect((await accept(admin, edit.token)).body.role).toBe('admin')
    expect((await accept(editor, view.token)).body.role).toBe('editor')
    expect((await accept(viewer, edit.token)).body.role).toBe('editor')
    const { items } = (await owner.call('GET', code('/invites'))).body
    expect(items.map((item: any) => [item.role, item.uses]).sort()).toEqual([['editor', 1], ['viewer', 0]])
  })

  it('needs an account and a name', async () => {
    const { token } = await invite()
    expect((await t.visitor().call('POST', `/v1/invites/${token}/accept`)).status).toBe(401)
    expect(await accept(guest, token)).toMatchObject({ status: 403, body: { error: { code: 'guest' } } })
    expect((await guest.call('PATCH', '/v1/me', { name: 'Guest' })).status).toBe(403)
    const nameless = t.visitor()
    await nameless.signIn('nameless@example.com')
    expect(await accept(nameless, token)).toMatchObject({ status: 400, body: { error: { code: 'name_needed' } } })
    expect((await nameless.call('PATCH', '/v1/me', { name: '  ' })).status).toBe(400)
    const mine = (await nameless.call('POST', '/v1/qr-codes', { type: 'url', data: { url: 'example.com' } })).body
    expect(mine.ownerName).toBeNull()
    expect((await nameless.call('POST', `/v1/qr-codes/${mine.id}/invites`, {})).body.error.code).toBe('name_needed')
  })

  it('stops when it is used up, even when people join at once', async () => {
    const { token } = await invite({ maxUses: 1 })
    const people = await Promise.all(['Pia', 'Pat', 'Pim'].map(person))
    const results = await Promise.all(people.map((who) => accept(who, token)))
    expect(results.map((res) => res.status).sort()).toEqual([200, 410, 410])
    expect((await fetch(`${t.base}/v1/invites/${token}`)).status).toBe(410)
    expect((await owner.call('GET', code('/invites'))).body.items).toEqual([])
  })

  it('stops when it expires or is turned off, and people stay', async () => {
    const late = await invite()
    await t.db.update(invites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invites.id, late.id))
    expect((await accept(stranger, late.token)).status).toBe(410)

    const off = await invite()
    expect((await accept(stranger, off.token)).status).toBe(200)
    expect((await owner.call('DELETE', code(`/invites/${off.id}`))).status).toBe(204)
    expect((await fetch(`${t.base}/v1/invites/${off.token}`)).status).toBe(410)
    expect((await stranger.call('GET', code())).status).toBe(200)

    const kept = await invite({ expiresInDays: null })
    await cleanUp(t.services)
    expect((await t.db.select().from(invites).where(eq(invites.qrCodeId, id))).map((row) => row.id)).toEqual([kept.id])
  })

  it('cannot be turned off from another QR code', async () => {
    const made = await invite()
    const other = (await stranger.call('POST', '/v1/qr-codes', { type: 'url', data: { url: 'example.com' } })).body
    expect((await stranger.call('DELETE', `/v1/qr-codes/${other.id}/invites/${made.id}`)).status).toBe(404)
  })

  it('has limits', async () => {
    const values = Array.from({ length: 19 }, (_, n) => ({ qrCodeId: id, token: `${id}-${n}`, role: 'viewer' as const }))
    await t.db.insert(invites).values(values)
    const { token } = await invite()
    expect((await owner.call('POST', code('/invites'), {})).body.error.code).toBe('too_many_invites')
    await t.db.insert(qrCodePeople).values(Array.from({ length: 97 }, () => ({ qrCodeId: id, userId: crypto.randomUUID(), role: 'viewer' as const })))
    expect((await accept(stranger, token)).body.error.code).toBe('too_many_people')
  })
})

it('gives API keys what their person may do, but hides links from read-only ones', async () => {
  const key = async (who: Visitor, access: string) => (await who.call('POST', '/v1/api-keys', { name: 'Key', access })).body.key as string
  const write = await key(owner, 'write')
  const read = await key(owner, 'read')
  const made = await owner.call('POST', code('/invites'), {}, write)
  expect(made.status).toBe(201)
  expect((await owner.call('GET', code('/people'), undefined, read)).status).toBe(200)
  expect((await owner.call('GET', code('/invites'), undefined, read)).body.error.code).toBe('read_only')
  expect((await owner.call('DELETE', code(`/people/${viewer.id}`), undefined, read)).status).toBe(403)
  const token = made.body.url.split('/join/')[1]
  expect((await accept(stranger, token, await key(stranger, 'read'))).status).toBe(403)
  expect((await accept(stranger, token, await key(stranger, 'write'))).status).toBe(200)
  expect((await viewer.call('PATCH', code(), { name: 'No' }, await key(viewer, 'write'))).status).toBe(403)
})

it('forgets someone who deletes their account', async () => {
  const leaver = await person('Lee')
  await t.db.insert(qrCodePeople).values({ qrCodeId: id, userId: leaver.id, role: 'admin' })
  const link = await invite({}, leaver)
  const mine = (await leaver.call('POST', '/v1/qr-codes', { type: 'url', data: { url: 'example.com' } })).body
  await t.db.insert(qrCodePeople).values({ qrCodeId: mine.id, userId: viewer.id, role: 'viewer' })
  expect((await leaver.call('GET', '/v1/me')).body).toMatchObject({ name: 'Lee', qrCodes: 1, shared: 1 })

  expect((await leaver.supabase.functions.invoke('delete-account', { body: {} })).data).toMatchObject({ ok: true })
  expect(await t.db.select().from(profiles).where(eq(profiles.userId, leaver.id))).toEqual([])
  expect(await t.db.select().from(qrCodePeople).where(eq(qrCodePeople.userId, leaver.id))).toEqual([])
  expect(await t.db.select().from(qrCodes).where(eq(qrCodes.id, mine.id))).toEqual([])
  // Their link still belongs to the QR code, and now says who owns it.
  expect(await (await fetch(`${t.base}/v1/invites/${link.token}`)).json()).toMatchObject({ invitedBy: 'Olive' })
})

it('tells phones which apps open invite links', async () => {
  const apple = await fetch(`${t.base}/.well-known/apple-app-site-association`)
  expect(apple.headers.get('content-type')).toContain('application/json')
  expect(await apple.json()).toEqual({ applinks: { details: [{ appIDs: ['TEAM.com.example'], components: [{ '/': '/join/*' }] }] } })
  expect(await (await fetch(`${t.base}/.well-known/assetlinks.json`)).json()).toMatchObject([
    { target: { package_name: 'com.example', sha256_cert_fingerprints: ['AA:BB', 'CC:DD'] } },
  ])
})
