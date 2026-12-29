import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { QrStyle } from '@qr-universe/qr'

export type QrType = 'url' | 'app_store' | 'contact' | 'wifi'
export type Role = 'viewer' | 'editor' | 'admin' | 'owner'
export type QrCode = {
  id: string
  name: string
  type: QrType
  data: Record<string, any>
  style: QrStyle
  dynamic: boolean
  scanUrl: string | null
  content: string
  status: 'active' | 'expired'
  expiresAt: string | null
  scanCount: number
  role: Role
  ownerName: string | null
  people: number
  warnings: string[]
  createdAt: string
}
export type Me = { id: string; guest: boolean; name: string | null; qrCodes: number; shared: number }
export type Person = { id: string; name: string | null; role: Role; you: boolean }
export type Invite = { id: string; url: string; role: 'viewer' | 'editor'; maxUses: number | null; uses: number; expiresAt: string | null }
export type InvitePreview = { qrCode: { id: string; name: string }; role: 'viewer' | 'editor'; invitedBy: string | null; yourRole: Role | null }
export type Who = { id: string; name: string | null; you: boolean }
export type HistoryEntry = {
  id: string
  what:
    | 'created' | 'name' | 'type' | 'url' | 'appStoreUrl' | 'playStoreUrl' | 'fallbackUrl'
    | 'firstName' | 'lastName' | 'organization' | 'title' | 'phone' | 'email' | 'website'
    | 'foreground' | 'background' | 'dots' | 'corners' | 'logo' | 'joined' | 'role' | 'left' | 'removed'
  action: 'added' | 'changed' | 'removed'
  to: string | null
  /** Null once they delete their account. */
  by: Who | null
  person: Who | null
  apiKey: boolean
  at: string
}
export type Breakdown = { name: string | null; scans: number }[]
export type Stats = {
  total: number
  days: { date: string; scans: number }[]
  countries: Breakdown
  cities: Breakdown
  devices: Breakdown
  systems: Breakdown
  browsers: Breakdown
}
export type ApiKey = { id: string; name: string; prefix: string; access: 'read' | 'write'; lastUsedAt: string | null; createdAt: string }

let client: SupabaseClient | undefined
/** Sign-in goes through our own server, which is the only thing that can reach the auth server. */
export const supabase = () => (client ??= createClient(location.origin, 'public', { auth: { detectSessionInUrl: false } }))

export const accessToken = async () => (await supabase().auth.getSession()).data.session?.access_token ?? null

export class Problem extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export async function api<T = void>(method: string, path: string, body?: unknown): Promise<T> {
  const token = await accessToken()
  let res: Response
  try {
    res = await fetch(`/v1${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new Problem('offline', 'Can’t reach the server. Check your connection and try again.')
  }
  if (res.status === 204) return undefined as T
  const reply = await res.json().catch(() => null)
  if (!res.ok) {
    const message = String(reply?.error?.message ?? 'Something went wrong. Try again.')
    // "data.url: Enter a web link" reads better without the field path.
    throw new Problem(reply?.error?.code ?? 'error', message.replace(/^[\w.]+: /, ''))
  }
  return reply as T
}
