import { createRemoteJWKSet, jwtVerify, SignJWT, type JWTPayload } from 'jose'
import type { Env } from '../env.ts'

export type Identity = { provider: string; provider_id?: string; id?: string; identity_data?: { sub?: string } }
export type AuthUser = { id: string; email?: string | null; phone?: string | null; is_anonymous?: boolean; identities?: Identity[] }
export type Claims = JWTPayload & { sub: string; is_anonymous?: boolean; amr?: { method?: string; timestamp?: number }[] }

/** Talks to the Supabase auth server, self-hosted or cloud. */
export function createAuthClient(env: Env) {
  const secret = env.AUTH_JWT_SECRET ? new TextEncoder().encode(env.AUTH_JWT_SECRET) : null
  const jwks = secret ? null : createRemoteJWKSet(new URL(`${env.AUTH_URL}/.well-known/jwks.json`))

  /** Checks a session token. Null when it's missing, expired or not ours. */
  async function verify(token: string): Promise<Claims | null> {
    try {
      const options = { audience: 'authenticated' }
      const { payload } = secret
        ? await jwtVerify(token, secret, { ...options, algorithms: ['HS256'] })
        : await jwtVerify(token, jwks!, options)
      return payload.sub ? (payload as Claims) : null
    } catch {
      return null
    }
  }

  async function adminHeaders(): Promise<Record<string, string>> {
    const key =
      env.AUTH_SECRET_KEY ??
      (await new SignJWT({ role: 'service_role' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1m').sign(secret!))
    return { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' }
  }

  const publicHeaders = (): Record<string, string> => (env.AUTH_PUBLISHABLE_KEY ? { apikey: env.AUTH_PUBLISHABLE_KEY } : {})

  return {
    verify,
    publicHeaders,
    url: env.AUTH_URL,

    /** Asks the auth server, so it also notices sessions that were signed out. */
    async getUser(token: string): Promise<AuthUser | null> {
      if (!token) return null
      const res = await fetch(`${env.AUTH_URL}/user`, { headers: { ...publicHeaders(), authorization: `Bearer ${token}` } })
      return res.ok ? ((await res.json()) as AuthUser) : null
    },

    async getUserById(id: string): Promise<AuthUser | null> {
      const res = await fetch(`${env.AUTH_URL}/admin/users/${id}`, { headers: await adminHeaders() })
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`auth: get user failed (${res.status})`)
      return (await res.json()) as AuthUser
    },

    async addContact(id: string, contact: { email: string } | { phone: string }): Promise<void> {
      const body = 'email' in contact ? { ...contact, email_confirm: true } : { ...contact, phone_confirm: true }
      const res = await fetch(`${env.AUTH_URL}/admin/users/${id}`, {
        method: 'PUT',
        headers: await adminHeaders(),
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new Error(`auth: update user failed (${res.status})`)
    },

    async deleteUser(id: string): Promise<void> {
      const res = await fetch(`${env.AUTH_URL}/admin/users/${id}`, { method: 'DELETE', headers: await adminHeaders() })
      if (!res.ok && res.status !== 404) throw new Error(`auth: delete user failed (${res.status})`)
    },
  }
}

export type AuthClient = ReturnType<typeof createAuthClient>
