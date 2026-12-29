import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { history, qrCodes } from '../src/db/schema.ts'
import { startServer, type TestServer } from './setup.ts'

type Visitor = ReturnType<TestServer['visitor']> & { id: string }

let t: TestServer
let owner: Visitor, sam: Visitor
let id: string

async function person(name: string): Promise<Visitor> {
  const visitor = t.visitor()
  const user = await visitor.signIn(`${name.toLowerCase()}@example.com`)
  await visitor.call('PATCH', '/v1/me', { name })
  return Object.assign(visitor, { id: user.id })
}
const path = (more = '') => `/v1/qr-codes/${id}${more}`
const edit = async (body: object, who: Visitor = owner, as?: string) => {
  const res = await who.call('PATCH', path(), body, as)
  expect(res.status, res.text).toBe(200)
}
const join = async (who: Visitor, role = 'editor') => {
  const { body } = await owner.call('POST', path('/invites'), { role })
  expect((await who.call('POST', `/v1/invites/${body.url.split('/join/')[1]}/accept`)).status).toBe(200)
}
type Entry = { id: string; what: string; action: string; to: string | null; by: { name: string; you: boolean } | null; person: { name: string } | null; apiKey: boolean }
const entries = async (who: Pick<Visitor, 'call'> = owner): Promise<Entry[]> => (await who.call('GET', path('/history'))).body.items
/** Newest first, without the "created" at the end. */
const changes = async () => (await entries()).slice(0, -1).map(({ what, action, to }) => [what, action, to])

beforeAll(async () => {
  t = await startServer()
  owner = await person('Olive')
  sam = await person('Sam')
}, 30_000)
afterAll(() => t.stop())
beforeEach(async () => {
  id = (await owner.call('POST', '/v1/qr-codes', { type: 'url', name: 'Menu', data: { url: 'example.com' } })).body.id
})

it('starts with who made it', async () => {
  const [made, ...rest] = await entries()
  expect(rest).toEqual([])
  expect(made).toMatchObject({ what: 'created', to: null, by: { id: owner.id, name: 'Olive', you: true }, person: null, apiKey: false })
})

it('has an entry for each thing that changed, and none for what stayed', async () => {
  await edit({ name: 'Menu', type: 'url', data: { url: 'https://example.com/' } })
  expect(await changes()).toEqual([])
  await edit({ name: 'Lunch', data: { url: 'example.com/lunch' } })
  expect(await changes()).toEqual([['url', 'changed', 'https://example.com/lunch'], ['name', 'changed', 'Lunch']])
  await edit({ style: { foreground: '#1E3A8A', dots: 'circle', corners: 'square' } })
  expect((await changes()).slice(0, 2)).toEqual([['dots', 'changed', 'circle'], ['foreground', 'changed', '#1e3a8a']])
})

it('lists the new details with a new type, and what was filled in or emptied', async () => {
  await edit({ type: 'contact', data: { firstName: 'Ann', phone: '555' } })
  expect(await changes()).toEqual([['phone', 'added', '555'], ['firstName', 'added', 'Ann'], ['type', 'changed', 'contact']])
  await edit({ data: { firstName: 'Ann', email: 'ann@example.com' } })
  expect((await changes()).slice(0, 2)).toEqual([['email', 'added', 'ann@example.com'], ['phone', 'removed', null]])
  const [type] = await t.db.select().from(history).where(eq(history.what, 'type'))
  expect(JSON.parse(type!.before!)).toEqual({ type: 'url', data: { url: 'https://example.com/' } })
})

it('says a logo changed without keeping it', async () => {
  const logo = (end: string) => `data:image/png;base64,iVBORw0KGgo${end}`
  await edit({ style: { logo: logo('AAAA=') } })
  await edit({ style: { logo: logo('BBBB=') } })
  await edit({ style: { logo: null } })
  expect(await changes()).toEqual([['logo', 'removed', null], ['logo', 'changed', null], ['logo', 'added', null]])
  expect(JSON.stringify(await t.db.select().from(history))).not.toContain('iVBOR')
})

it('never holds a Wi-Fi password', async () => {
  id = (await owner.call('POST', '/v1/qr-codes', { type: 'wifi', data: { ssid: 'Nest', password: 'hunter22' } })).body.id
  await edit({ name: 'Guests' })
  expect(await changes()).toEqual([['name', 'changed', 'Guests']])
  expect(JSON.stringify(await t.db.select().from(history))).not.toContain('hunter22')
})

it('keeps no entry for a change that was refused', async () => {
  expect((await owner.call('PATCH', path(), { name: 'New', data: { url: 'https://qr.example/x' } })).status).toBe(400)
  expect(await changes()).toEqual([])
})

it('follows people as they join, change role, leave and are removed', async () => {
  await join(sam, 'viewer')
  await join(sam, 'editor')
  await owner.call('PATCH', path(`/people/${sam.id}`), { role: 'admin' })
  await owner.call('PATCH', path(`/people/${sam.id}`), { role: 'admin' })
  await sam.call('DELETE', path(`/people/${sam.id}`))
  await join(sam, 'viewer')
  await owner.call('DELETE', path(`/people/${sam.id}`))
  expect((await entries()).slice(0, -1).map(({ what, to, by, person }) => [by!.name, what, person!.name, to])).toEqual([
    ['Olive', 'removed', 'Sam', null],
    ['Sam', 'joined', 'Sam', 'viewer'],
    ['Sam', 'left', 'Sam', null],
    ['Olive', 'role', 'Sam', 'admin'],
    ['Sam', 'role', 'Sam', 'editor'],
    ['Sam', 'joined', 'Sam', 'viewer'],
  ])
})

it('shows everyone on the QR code the same history, and nobody else', async () => {
  expect((await sam.call('GET', path('/history'))).status).toBe(404)
  expect((await t.visitor().call('GET', path('/history'))).status).toBe(401)
  await join(sam, 'viewer')
  const seen = await entries(sam)
  expect(seen.map((entry) => entry.id)).toEqual((await entries()).map((entry) => entry.id))
  expect(seen.map((entry) => entry.by!.you)).toEqual([true, false])
})

it('tells what an API key did', async () => {
  const { key } = (await owner.call('POST', '/v1/api-keys', { name: 'Secret project' })).body
  await edit({ name: 'By key' }, owner, key)
  await edit({ name: 'By hand' })
  expect((await entries()).map((entry) => entry.apiKey)).toEqual([false, true, false])
  expect((await owner.call('GET', path('/history'))).text).not.toContain('Secret project')
})

it('comes in pages', async () => {
  for (const name of ['A', 'B', 'C']) await edit({ name })
  const first = (await owner.call('GET', path('/history?limit=2'))).body
  const second = (await owner.call('GET', path(`/history?limit=2&cursor=${first.nextCursor}`))).body
  expect([...first.items, ...second.items].map((entry: Entry) => entry.to)).toEqual(['C', 'B', 'A', null])
  expect(second.nextCursor).toBeNull()
  expect((await owner.call('GET', path('/history?cursor=nope'))).status).toBe(400)
})

it('misses nothing when edits come together', async () => {
  await Promise.all(['foreground', 'background'].map((part) => edit({ style: { [part]: '#123456' } })))
  expect((await changes()).map(([what]) => what).sort()).toEqual(['background', 'foreground'])
  expect((await owner.call('GET', path())).body.style).toMatchObject({ foreground: '#123456', background: '#123456' })
})

it('moves along when a guest signs in', async () => {
  const guest = t.visitor()
  await guest.supabase.auth.signInAnonymously()
  id = (await guest.call('POST', '/v1/qr-codes', { type: 'url', data: { url: 'example.com' } })).body.id
  expect((await entries(guest))[0]!.by!.you).toBe(true)
  await owner.call('POST', '/v1/me/claim-guest', { guestToken: await guest.token() })
  expect((await entries())[0]!.by).toMatchObject({ name: 'Olive', you: true })
})

it('forgets the name of someone who deletes their account, and goes with the QR code', async () => {
  const pat = await person('Pat')
  await join(pat)
  await edit({ name: 'By Pat' }, pat)
  const { error } = await pat.supabase.functions.invoke('delete-account', { body: {}, headers: { 'x-forwarded-for': pat.ip } })
  expect(error).toBeNull()
  expect((await entries()).map(({ what, by, person }) => [what, by?.name ?? null, person])).toEqual([
    ['left', null, null], ['name', null, null], ['joined', null, null], ['created', 'Olive', null],
  ])
  await owner.call('DELETE', path())
  expect(await t.db.select().from(history).where(eq(history.qrCodeId, id))).toEqual([])
  expect(await t.db.select().from(qrCodes).where(eq(qrCodes.id, id))).toEqual([])
})
