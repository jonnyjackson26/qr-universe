import { getConnInfo } from '@hono/node-server/conninfo'
import type { Context } from 'hono'
import type { AuthClient } from './auth/client.ts'
import type { Db } from './db/client.ts'
import type { Env } from './env.ts'

/** What every route needs. Passed in, so tests can swap parts. */
export type Services = {
  env: Env
  db: Db
  auth: AuthClient
  /** Work that finishes after the response is sent. */
  later: (work: Promise<unknown>) => void
}

export type Actor = {
  userId: string
  guest: boolean
  /** API keys can manage codes, but not the account or other keys. */
  via: 'session' | 'key'
  access: 'read' | 'write'
}

export type AppEnv = { Variables: { actor: Actor } }

/** An error the caller can act on. `code` is stable; `message` is for people. */
export class ApiError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 429 | 500 | 502 | 503
  readonly code: string
  constructor(status: ApiError['status'], code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function clientIp(c: Context, env: Env): string {
  if (env.TRUST_PROXY) {
    // The last entry is the one our own proxy added. Earlier ones can be made up.
    const forwarded = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim()
    if (forwarded) return forwarded
  }
  try {
    return getConnInfo(c).remote.address ?? 'unknown'
  } catch {
    return 'unknown'
  }
}
