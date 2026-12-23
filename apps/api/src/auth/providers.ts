import { createRemoteJWKSet, decodeJwt, importPKCS8, jwtVerify, SignJWT } from 'jose'
import type { Env } from '../env.ts'
import { sha256 } from '../lib/crypto.ts'
import type { AuthUser, Claims } from './client.ts'

/** How recent a sign-in has to be before an account can be deleted. */
const REAUTH_WINDOW_S = 10 * 60
const APPLE = 'https://appleid.apple.com'
const appleKeys = createRemoteJWKSet(new URL(`${APPLE}/auth/keys`))
const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))

export type AppleRevoked = 'revoked' | 'failed' | 'not_configured' | 'no_code' | 'not_linked'
export type AppleBody = { identityToken?: string; authorizationCode?: string | null; nonce?: string }
export type AppleProof = { clientId: string; authorizationCode: string }

const nowS = () => Math.floor(Date.now() / 1000)

export function identitySub(user: AuthUser, provider: string): string | null {
  const identity = user.identities?.find((item) => item.provider === provider)
  return identity ? (identity.identity_data?.sub ?? identity.provider_id ?? identity.id ?? null) : null
}

/** A real sign-in inside the window. Refreshing a session keeps its old sign-in time. */
export function hasRecentSignIn(token: string): boolean {
  const { amr } = decodeJwt(token) as Claims
  return (amr ?? []).some((entry) => entry.method !== 'token_refresh' && (entry.timestamp ?? 0) >= nowS() - REAUTH_WINDOW_S)
}

/** A just-issued Apple token for this Apple ID, carrying our nonce. Throws on a bad token. */
export async function verifyApple(env: Env, body: AppleBody, appleSub: string): Promise<AppleProof | null> {
  if (!body.identityToken || !body.nonce || !env.APPLE_CLIENT_IDS.length) return null
  const { payload } = await jwtVerify(body.identityToken, appleKeys, { issuer: APPLE, audience: env.APPLE_CLIENT_IDS })
  const fresh = (payload.iat ?? 0) >= nowS() - REAUTH_WINDOW_S
  if (payload.sub !== appleSub || !fresh || payload.nonce !== sha256(body.nonce)) return null
  const clientId = Array.isArray(payload.aud) ? payload.aud[0] : payload.aud
  return clientId ? { clientId, authorizationCode: body.authorizationCode ?? '' } : null
}

/** A just-issued Google token for this Google account. Throws on a bad token. */
export async function verifyGoogle(env: Env, body: { idToken?: string }, googleSub: string): Promise<boolean> {
  if (!body.idToken || !env.GOOGLE_CLIENT_IDS.length) return false
  const { payload } = await jwtVerify(body.idToken, googleKeys, {
    issuer: ['https://accounts.google.com', 'accounts.google.com'],
    audience: env.GOOGLE_CLIENT_IDS,
  })
  return payload.sub === googleSub && (payload.iat ?? 0) >= nowS() - REAUTH_WINDOW_S
}

/**
 * Ends the app's access to the person's Apple ID, which the App Store requires
 * when an account is deleted. Never throws; the result says what happened.
 */
export async function revokeApple(env: Env, proof: AppleProof | null, linked: boolean): Promise<AppleRevoked> {
  if (!linked) return 'not_linked'
  if (!proof?.authorizationCode) return 'no_code'
  const key = env.APPLE_KEYS[proof.clientId]
  if (!key || !env.APPLE_TEAM_ID) return 'not_configured'
  try {
    const pem = key.p8.includes('PRIVATE KEY') ? key.p8 : Buffer.from(key.p8, 'base64').toString()
    const clientSecret = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: key.keyId })
      .setIssuer(env.APPLE_TEAM_ID)
      .setIssuedAt()
      .setExpirationTime('5m')
      .setAudience(APPLE)
      .setSubject(proof.clientId)
      .sign(await importPKCS8(pem, 'ES256'))
    const client = { client_id: proof.clientId, client_secret: clientSecret }

    const exchange = await fetch(`${APPLE}/auth/token`, {
      method: 'POST',
      body: new URLSearchParams({ ...client, code: proof.authorizationCode, grant_type: 'authorization_code' }),
    })
    const tokens = (await exchange.json().catch(() => ({}))) as { refresh_token?: string; access_token?: string; error?: string }
    const token = tokens.refresh_token ?? tokens.access_token
    if (!exchange.ok || !token) {
      console.error('apple: token exchange failed', exchange.status, tokens.error)
      return 'failed'
    }
    const revoke = await fetch(`${APPLE}/auth/revoke`, {
      method: 'POST',
      body: new URLSearchParams({ ...client, token, token_type_hint: tokens.refresh_token ? 'refresh_token' : 'access_token' }),
    })
    if (!revoke.ok) console.error('apple: revoke failed', revoke.status)
    return revoke.ok ? 'revoked' : 'failed'
  } catch (error) {
    console.error('apple: revoke error', error)
    return 'failed'
  }
}
