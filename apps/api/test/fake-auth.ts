import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomUUID } from 'node:crypto'
import { jwtVerify, SignJWT } from 'jose'
import postgres from 'postgres'

/**
 * A stand-in for the Supabase auth server, copying the replies we rely on
 * (checked against supabase/auth v2.200.0). It keeps users in auth.users like the
 * real one. `smoke.ts` runs the same flows against the real server.
 */
export async function startFakeAuth(databaseUrl: string, jwtSecret: string) {
  const sql = postgres(databaseUrl, { onnotice: () => {} })
  await sql`create schema if not exists auth`
  await sql`create table if not exists auth.users (id uuid primary key, email text unique, phone text unique, is_anonymous boolean not null default false, identities jsonb not null default '[]')`
  const secret = new TextEncoder().encode(jwtSecret)
  const codes = new Map<string, string>()
  const refresh = new Map<string, string>()
  const requests: { method: string; path: string; headers: IncomingMessage['headers'] }[] = []

  type User = { id: string; email: string | null; phone: string | null; is_anonymous: boolean; identities: { identity_id: string; provider: string; identity_data: { sub: string; email?: string } }[] }
  const find = async (id: string) => (await sql<User[]>`select * from auth.users where id = ${id}`)[0]

  const token = (user: Pick<User, 'id' | 'is_anonymous'>, options: { signedInAt?: number; expiresIn?: number } = {}) => {
    const now = Math.floor(Date.now() / 1000)
    return new SignJWT({
      role: 'authenticated', is_anonymous: user.is_anonymous,
      amr: [{ method: user.is_anonymous ? 'anonymous' : 'otp', timestamp: options.signedInAt ?? now }],
    }).setProtectedHeader({ alg: 'HS256' }).setSubject(user.id).setAudience('authenticated').setIssuedAt().setExpirationTime(now + (options.expiresIn ?? 3600)).sign(secret)
  }
  const session = async (user: User) => {
    const refreshToken = randomUUID()
    refresh.set(refreshToken, user.id)
    return { access_token: await token(user), token_type: 'bearer', expires_in: 3600, refresh_token: refreshToken, user }
  }

  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = raw ? JSON.parse(raw) : {}
    const url = new URL(req.url!, 'http://x')
    requests.push({ method: req.method!, path: url.pathname, headers: req.headers })
    const send = (status: number, data?: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(data === undefined ? undefined : JSON.stringify(data))
    }
    const claims = await jwtVerify(req.headers.authorization?.slice(7) ?? '', secret).then((r) => r.payload, () => null)
    const route = `${req.method} ${url.pathname}`
    const admin = url.pathname.match(/^\/admin\/users\/(.+)$/)

    if (admin) {
      if (claims?.role !== 'service_role') return send(403, { msg: 'not admin' })
      const user = await find(admin[1]!)
      if (!user) return send(404, { msg: 'User not found' })
      if (req.method === 'DELETE') return void (await sql`delete from auth.users where id = ${user.id}`), send(200, {})
      if (req.method === 'PUT') {
        try {
          await sql`update auth.users set is_anonymous = false, email = coalesce(${body.email ?? null}, email), phone = coalesce(${body.phone?.replace('+', '') ?? null}, phone) where id = ${user.id}`
        } catch {
          return send(500, { msg: 'Error updating user' }) // what the real one says for a taken email
        }
      }
      return send(200, await find(user.id))
    }
    if (route === 'POST /signup') {
      const id = randomUUID()
      await sql`insert into auth.users (id, is_anonymous) values (${id}, true)`
      return send(200, await session((await find(id))!))
    }
    if (route === 'POST /otp') return codes.set(body.email ?? body.phone, '123456'), send(200, {})
    if (route === 'POST /verify') {
      const who = body.email ?? body.phone
      if (codes.get(who) !== body.token) return send(403, { code: 403, error_code: 'otp_expired', msg: 'Token has expired or is invalid' })
      codes.delete(who)
      const [column, value] = body.email ? ['email', who] : ['phone', who.replace('+', '')]
      const [existing] = await sql<User[]>`select * from auth.users where ${sql(column)} = ${value}`
      const id = existing?.id ?? randomUUID()
      if (!existing) await sql`insert into auth.users ${sql({ id, [column]: value } as Record<string, string>)}`
      return send(200, await session((await find(id))!))
    }
    if (route === 'POST /token' && url.searchParams.get('grant_type') === 'refresh_token') {
      const user = await find(refresh.get(body.refresh_token) ?? randomUUID())
      return user ? send(200, await session(user)) : send(400, { error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' })
    }
    // Any token works here: "<sub>|<email>". The real server checks Google's and Apple's signatures.
    if (route === 'POST /token' && url.searchParams.get('grant_type') === 'id_token') {
      const [sub, email] = String(body.id_token).split('|') as [string, string?]
      const [owner] = await sql<User[]>`select * from auth.users where identities @> ${sql.json([{ provider: body.provider, identity_data: { sub } }])}`
      const identity = { identity_id: randomUUID(), provider: body.provider, identity_data: { sub, email } }
      if (body.link_identity) {
        const user = claims?.sub && (await find(claims.sub))
        if (!user) return send(403, { msg: 'invalid' })
        if (owner) return send(422, { code: 422, error_code: 'identity_already_exists', msg: 'Identity is already linked to another user' })
        await sql`update auth.users set is_anonymous = false, identities = identities || ${sql.json([identity])} where id = ${user.id}`
        return send(200, await session((await find(user.id))!))
      }
      const id = owner?.id ?? randomUUID()
      if (!owner) await sql`insert into auth.users (id, email, identities) values (${id}, ${email ?? null}, ${sql.json([identity])})`
      return send(200, await session((await find(id))!))
    }
    const unlink = url.pathname.match(/^\/user\/identities\/(.+)$/)
    if (unlink && req.method === 'DELETE') {
      const user = claims?.sub && (await find(claims.sub))
      if (!user) return send(403, { msg: 'invalid' })
      if (user.identities.length < 2) return send(422, { code: 422, error_code: 'single_identity_not_deletable', msg: 'User must have at least 1 identity after unlinking' })
      await sql`update auth.users set identities = ${sql.json(user.identities.filter((item) => item.identity_id !== unlink[1]))} where id = ${user.id}`
      return send(200, {})
    }
    if (route === 'GET /user') {
      const user = claims?.sub && (await find(claims.sub))
      return user ? send(200, user) : send(403, { msg: 'invalid' })
    }
    if (route === 'POST /logout') return send(204)
    send(404, { msg: 'not found' })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests, token, sql, find,
    close: async () => { server.closeAllConnections(); server.close(); await sql.end() },
  }
}
