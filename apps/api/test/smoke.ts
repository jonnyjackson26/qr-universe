/**
 * Runs the whole sign-in story against a running copy with the real auth server.
 * Start it first: docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build --wait
 */
import assert from 'node:assert/strict'
import { createClient } from '@supabase/supabase-js'

const base = process.env.BASE_URL ?? 'http://localhost:3000'
const mail = process.env.MAIL_URL ?? 'http://localhost:8025'
const step = (text: string) => console.log(`ok  ${text}`)

const supabase = createClient(base, 'public', { auth: { persistSession: false, autoRefreshToken: false } })
const token = async () => (await supabase.auth.getSession()).data.session!.access_token
async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}
const scan = (url: string) =>
  fetch(`${base}${new URL(url).pathname}`, { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (iPhone) Mobile Safari' } })

async function codeSentTo(address: string): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const { messages } = (await (await fetch(`${mail}/api/v1/search?query=${encodeURIComponent(`to:${address}`)}`)).json()) as any
    if (messages?.length) {
      const { HTML, Subject } = (await (await fetch(`${mail}/api/v1/message/${messages[0].ID}`)).json()) as any
      const code = Subject.match(/^(\d{6}) is your .+ code$/)?.[1]
      assert.ok(code, `unexpected subject: ${Subject}`)
      assert.ok(HTML.includes(code) && HTML.includes('It works for 15 minutes'), 'the email should use our template')
      return code
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`no email arrived for ${address}`)
}

async function signIn(address: string) {
  await fetch(`${mail}/api/v1/messages`, { method: 'DELETE' })
  const sent = await supabase.auth.signInWithOtp({ email: address })
  assert.equal(sent.error, null, sent.error?.message)
  const { data, error } = await supabase.auth.verifyOtp({ email: address, token: await codeSentTo(address), type: 'email' })
  assert.equal(error, null, error?.message)
  return data.user!
}

for (const path of ['/', '/codes', '/privacy']) {
  const res = await fetch(`${base}${path}`)
  assert.equal(res.status, 200, path)
  assert.match(await res.text(), /<html/, path)
}
assert.equal((await fetch(`${base}/no-such-page`)).status, 404)
assert.equal(((await (await fetch(`${base}/config.json`)).json()) as any).signIn.email, true)
step('the website loads')

const address = `smoke-${Date.now()}@example.com`
let accountId = ''

for (const kind of ['new', 'existing'] as const) {
  const { data, error } = await supabase.auth.signInAnonymously()
  assert.equal(error, null, error?.message)
  assert.equal(data.user?.is_anonymous, true)
  const made = await call('POST', '/v1/qr-codes', { type: 'url', data: { url: 'https://example.com' } })
  assert.equal(made.status, 201)
  assert.ok(made.body.expiresAt)
  assert.equal((await scan(made.body.scanUrl)).headers.get('location'), 'https://example.com/')
  step(`a guest makes a working code (${kind} account next)`)

  const guestToken = await token()
  const user = await signIn(address)
  if (kind === 'existing') assert.equal(user.id, accountId)
  accountId = user.id
  assert.equal(user.is_anonymous, false)
  step(`signs in to a ${kind} account with an emailed code`)

  assert.deepEqual((await call('POST', '/v1/me/claim-guest', { guestToken })).body, { moved: 1 })
  assert.equal((await call('GET', `/v1/qr-codes/${made.body.id}`)).body.expiresAt, null)
  step('keeps the code, which no longer expires')
}

assert.equal((await supabase.auth.refreshSession()).error, null)
step('refreshes the session')

for (const path of ['admin/users', 'recover', 'admin/generate_link']) {
  assert.equal((await fetch(`${base}/auth/v1/${path}`, { method: 'POST', body: '{}' })).status, 404)
}
step('private auth endpoints are closed')

const { items } = (await call('GET', '/v1/qr-codes')).body
assert.equal(items.length, 2)
const gone = await supabase.functions.invoke('delete-account', { body: {} })
assert.equal(gone.error, null, gone.error?.message)
assert.equal((await scan(items[0].scanUrl)).status, 404)
assert.equal((await supabase.auth.getUser()).data.user, null)
step('deletes the account and everything in it')

console.log('\nSign-in works end to end with the real auth server.')
