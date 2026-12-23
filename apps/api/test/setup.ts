import { serve } from '@hono/node-server'
import { createClient } from '@supabase/supabase-js'
import { randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import { createApp } from '../src/app.ts'
import { createAuthClient } from '../src/auth/client.ts'
import type { Services } from '../src/context.ts'
import { connect, runMigrations } from '../src/db/client.ts'
import { readEnv } from '../src/env.ts'
import { startFakeAuth } from './fake-auth.ts'

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres'
export const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'

/** A real server on a fresh database, used the way the website and app use it. */
export async function startServer(overrides: Record<string, string> = {}) {
  const name = `qr_test_${randomBytes(6).toString('hex')}`
  const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} })
  await admin.unsafe(`create database ${name}`)
  const databaseUrl = Object.assign(new URL(ADMIN_URL), { pathname: `/${name}` }).href
  const jwtSecret = 'test-secret-that-is-at-least-32-characters'
  const fake = await startFakeAuth(databaseUrl, jwtSecret)
  await runMigrations(databaseUrl, fileURLToPath(new URL('../migrations', import.meta.url)))

  const { db, close } = connect(databaseUrl)
  const pending: Promise<unknown>[] = []
  const env = readEnv({
    PUBLIC_URL: 'https://qr.example', DATABASE_URL: databaseUrl, AUTH_URL: fake.url, AUTH_JWT_SECRET: jwtSecret,
    CRON_SECRET: 'cron-secret-for-tests', TRUST_PROXY: 'true', GEO_HEADERS: 'vercel', ...overrides,
  })
  const services: Services = { env, db, auth: createAuthClient(env), later: (work) => void pending.push(Promise.resolve(work)) }
  const server = serve({ fetch: createApp(services).fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise((resolve) => server.once('listening', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  let visitors = 0
  /** A separate browser: its own session and its own IP address. */
  const visitor = () => {
    const ip = `203.0.113.${++visitors}`
    const supabase = createClient(base, 'public', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { 'x-forwarded-for': ip } },
    })
    const token = async () => (await supabase.auth.getSession()).data.session?.access_token
    const call = async (method: string, path: string, body?: unknown, as?: string) => {
      const bearer = as ?? (await token())
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'x-forwarded-for': ip, 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const text = await res.text()
      return { status: res.status, headers: res.headers, text, body: text.startsWith('{') ? JSON.parse(text) : null }
    }
    const signIn = async (email: string) => {
      await supabase.auth.signInWithOtp({ email })
      const { data, error } = await supabase.auth.verifyOtp({ email, token: '123456', type: 'email' })
      if (error) throw error
      return data.user!
    }
    return { supabase, token, call, signIn, ip }
  }

  return {
    base, db, env, fake, services, visitor,
    settle: () => Promise.all(pending.splice(0)),
    scan: (path: string, headers: Record<string, string> = {}, method = 'GET') =>
      fetch(`${base}${path}`, { method, redirect: 'manual', headers: { 'user-agent': PHONE, ...headers } }),
    stop: async () => {
      await Promise.allSettled(pending)
      await new Promise((resolve) => server.close(resolve))
      await close()
      await fake.close()
      await admin.unsafe(`drop database ${name} with (force)`)
      await admin.end()
    },
  }
}
export type TestServer = Awaited<ReturnType<typeof startServer>>
