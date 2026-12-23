import { Hono } from 'hono'
import { ApiError, clientIp, type Services } from '../context.ts'
import { maskIp } from '../lib/crypto.ts'
import { allow, HOUR } from '../lib/rate-limit.ts'

const UUID = '[0-9a-f-]{36}'

/**
 * /auth/v1: the only door to the auth server. Clients use supabase-js and point
 * it at this server. Only the calls our sign-in uses get through; anything that
 * would reveal whether an address has an account, or skip our own checks, doesn't.
 */
const ALLOWED: [method: string, path: RegExp][] = [
  ['POST', /^\/signup$/],
  ['POST', /^\/otp$/],
  ['POST', /^\/verify$/],
  ['POST', /^\/token$/],
  ['POST', /^\/logout$/],
  ['GET', /^\/user$/],
  ['DELETE', new RegExp(`^/user/identities/${UUID}$`)],
  ['GET', /^\/settings$/],
  ['GET', /^\/health$/],
  ['GET', /^\/\.well-known\/jwks\.json$/],
]

const GRANTS = new Set(['refresh_token', 'id_token'])
const PASS_BACK = ['content-type', 'x-supabase-api-version', 'x-sb-error-code', 'retry-after']

const refuse = (status: 400 | 403 | 404 | 413 | 429, code: string, msg: string) =>
  Response.json({ code: status, error_code: code, msg }, { status, headers: { 'x-sb-error-code': code } })

export function authProxy({ env, db, auth }: Services) {
  return new Hono().all('/*', async (c) => {
    const path = c.req.path.replace(/^\/auth\/v1/, '')
    if (!ALLOWED.some(([method, test]) => method === c.req.method && test.test(path))) {
      return refuse(404, 'not_available', 'Not available')
    }
    const grant = c.req.query('grant_type')
    if (path === '/token' && !GRANTS.has(grant ?? '')) return refuse(403, 'not_available', 'Not available')

    const text = c.req.method === 'GET' ? '' : await c.req.text()
    if (text.length > 64_000) return refuse(413, 'too_large', 'Too large')
    let body: Record<string, unknown> = {}
    if (text) {
      try {
        body = JSON.parse(text)
      } catch {
        return refuse(400, 'bad_json', 'Invalid request')
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse(400, 'bad_json', 'Invalid request')
    }

    const ip = clientIp(c, env)
    const caller = maskIp(ip, env.CRON_SECRET)

    if (path === '/signup') {
      // Guests only. Everyone else signs in with a code, Google or Apple.
      if ('email' in body || 'phone' in body || 'password' in body) return refuse(403, 'not_available', 'Not available')
      if (!(await allow(db, `guest:${caller}`, 20, HOUR))) return refuse(429, 'over_request_rate_limit', 'Too many requests. Try again later.')
    }
    if (path === '/otp') {
      // With create_user: false the reply says whether the address has an account.
      if (body.create_user === false) return refuse(403, 'not_available', 'Not available')
      const target = String(body.email ?? body.phone ?? '').trim().toLowerCase()
      const ok = (await allow(db, `otp:${caller}`, 20, HOUR)) && (await allow(db, `otp:${maskIp(target, env.CRON_SECRET)}`, 6, HOUR))
      if (!ok) return refuse(429, 'over_request_rate_limit', 'Too many codes. Try again later.')
    }

    const headers = new Headers(auth.publicHeaders())
    if (text) headers.set('content-type', 'application/json')
    headers.set('x-forwarded-for', ip)
    const apiVersion = c.req.header('x-supabase-api-version')
    if (apiVersion) headers.set('x-supabase-api-version', apiVersion)
    // supabase-js sends its own key here until someone signs in. Only pass on sessions.
    const authorization = c.req.header('authorization') ?? ''
    if (/^Bearer [^.\s]+\.[^.\s]+\.[^.\s]+$/.test(authorization)) headers.set('authorization', authorization)

    // Only the query settings we know about.
    const query = new URLSearchParams()
    if (grant) query.set('grant_type', grant)
    const scope = c.req.query('scope')
    if (path === '/logout' && scope) query.set('scope', scope)

    let res: Response
    try {
      res = await fetch(`${auth.url}${path}${query.size ? `?${query}` : ''}`, {
        method: c.req.method,
        headers,
        body: text || undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      })
    } catch (error) {
      console.error('auth server unreachable', error)
      throw new ApiError(502, 'auth_unavailable', 'Sign-in is not available right now. Try again soon.')
    }
    const reply = new Headers({ 'cache-control': 'no-store' })
    for (const name of PASS_BACK) {
      const value = res.headers.get(name)
      if (value) reply.set(name, value)
    }
    const empty = res.status === 204
    return new Response(empty ? null : await res.text(), { status: res.status, headers: reply })
  })
}
