/**
 * Sets up the hosted copy on Supabase and Vercel, using the same secrets folder as
 * RNTemplate's `npm run setup`. Safe to run again.
 *
 *   pnpm cloud --app ../qruniverse           do it
 *   pnpm cloud --app ../qruniverse --check   only say what it found
 *
 * Self-hosting? You don't need this. Use setup.sh.
 */
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { codeEmail } from '../apps/api/src/auth/email.ts'
import type { Env } from '../apps/api/src/env.ts'

const { values: flags } = parseArgs({
  options: {
    app: { type: 'string' },
    check: { type: 'boolean', default: false },
    url: { type: 'string', default: 'https://beta.qr-universe.com' },
    project: { type: 'string', default: 'khgefbojenaakiaeatao' },
  },
})
const secretsDir = process.env.SECRETS_DIR ?? join(homedir(), 'JACKSON_SOFTWARE', 'secrets')

const stop = (message: string): never => {
  console.error(`\n${message}`)
  process.exit(1)
}

/** KEY=value lines, ignoring comments. The same rules as RNTemplate. */
function readKeys(file: string): Record<string, string> {
  if (!existsSync(file)) return {}
  const lines = readFileSync(file, 'utf8').split(/\r?\n/).map((line) => line.trim())
  return Object.fromEntries(
    lines
      .filter((line) => line && !line.startsWith('#') && line.includes('='))
      .map((line) => [line.slice(0, line.indexOf('=')).trim(), line.slice(line.indexOf('=') + 1).replace(/\s+#.*$/, '').trim().replace(/^(["'])(.*)\1$/, '$2')]),
  )
}
const secret = (name: string) => readKeys(join(secretsDir, name))

const resend = secret('resend.txt')
const twilio = secret('twilio.txt')
const token = process.env.SUPABASE_ACCESS_TOKEN || secret('supabase.txt').SUPABASE_ACCESS_TOKEN
const app = flags.app ? readKeys(join(resolve(flags.app), '.env.local')) : {}
const appConfig = flags.app && existsSync(join(resolve(flags.app), 'app.config.ts')) ? readFileSync(join(resolve(flags.app), 'app.config.ts'), 'utf8') : ''
const bundleId = appConfig.match(/const getUniqueIdentifier = [\s\S]*?\n\};/)?.[0].split('\n').find((line) => /return "/.test(line) && !/IS_DEV/.test(line))?.match(/"([^"]+)"/)?.[1]

const needed: [label: string, value: unknown, fix: string][] = [
  ['Supabase access token', token, `Make one at https://supabase.com/dashboard/account/tokens (signed in as the account that owns the project). Save it in ${join(secretsDir, 'supabase.txt')} as SUPABASE_ACCESS_TOKEN=...`],
  ['Resend key and domain', resend.RESEND_API_KEY && resend.RESEND_DOMAIN, 'Fill in resend.txt.'],
  ['Twilio API key', twilio.API_KEY_SID && twilio.API_KEY_CLIENT_SECRET, 'Fill in twilio.txt.'],
  ['Google client IDs', app.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID && app.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID, "Run the mobile app's setup first (the google step), then pass its folder with --app."],
  ['Bundle ID', bundleId && !bundleId.includes('rntemplate') && bundleId, "Run the mobile app's setup first (the localize step), then pass its folder with --app."],
]
console.log(`Secrets: ${secretsDir}`)
for (const [label, value] of needed) console.log(`  ${value ? 'found  ' : 'MISSING'} ${label}`)
const missing = needed.filter(([, value]) => !value)
if (missing.length) stop(missing.map(([label, , fix]) => `${label}: ${fix}`).join('\n'))
if (flags.check) process.exit(0)

async function supabase<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`https://api.supabase.com/v1/projects/${flags.project}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) stop(`Supabase said no to ${method} ${path} (${res.status}): ${(await res.text()).slice(0, 300)}`)
  return (await res.json().catch(() => null)) as T
}

/** One Verify service per app, found by name. The same as RNTemplate's twilio step. */
async function verifyService(name: string): Promise<string> {
  const headers = { authorization: `Basic ${Buffer.from(`${twilio.API_KEY_SID}:${twilio.API_KEY_CLIENT_SECRET}`).toString('base64')}` }
  let url: string | null = 'https://verify.twilio.com/v2/Services?PageSize=50'
  while (url) {
    const res: Response = await fetch(url, { headers })
    if (!res.ok) stop(`Twilio said no (${res.status}). Check twilio.txt.`)
    const page = (await res.json()) as { services?: { friendly_name: string; sid: string }[]; meta?: { next_page_url?: string } }
    const found = page.services?.find((service) => service.friendly_name === name)
    if (found) return found.sid
    url = page.meta?.next_page_url ?? null
  }
  const made = await fetch('https://verify.twilio.com/v2/Services', { method: 'POST', headers, body: new URLSearchParams({ FriendlyName: name }) })
  if (!made.ok) stop(`Twilio couldn't make a Verify service (${made.status}).`)
  return ((await made.json()) as { sid: string }).sid
}

/** npx is a .cmd file on Windows, which only runs through a shell. No secrets go in args. */
function run(args: string[], options: { env?: Record<string, string>; input?: string } = {}) {
  const { status } = spawnSync('npx', ['--yes', ...args], {
    shell: process.platform === 'win32',
    stdio: [options.input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
    input: options.input,
    env: { ...process.env, ...options.env },
  })
  return status === 0
}

const name = 'QR Universe'
const shared = {
  PUBLIC_URL: flags.url!,
  RESEND_API_KEY: resend.RESEND_API_KEY!,
  EMAIL_FROM: `qruniverse@${resend.RESEND_DOMAIN}`,
  TWILIO_KEY_SID: twilio.API_KEY_SID!,
  TWILIO_KEY_SECRET: twilio.API_KEY_CLIENT_SECRET!,
  TWILIO_VERIFY_SID: await verifyService(name),
  GOOGLE_CLIENT_IDS: `${app.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID},${app.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID}`,
  APPLE_CLIENT_IDS: `${bundleId},${bundleId}.dev`,
}
console.log('\nTwilio is ready')

// 1. Sign-in settings. Supabase shows every change and asks before saving.
mkdirSync('supabase/templates', { recursive: true })
writeFileSync('supabase/templates/code-email.html', codeEmail({ APP_NAME: name, BRAND_COLOR: '#000000' } as Env).html)
if (!run(['supabase@3', 'config', 'push', `--remote=${flags.project}`], { env: { ...shared, SUPABASE_ACCESS_TOKEN: token! } })) {
  stop('The sign-in settings were not saved. Nothing after this ran.')
}

// 2. Vercel project. Asks you to sign in the first time.
if (!run(['vercel@latest', 'link', '--yes', '--project', 'qr-universe'])) stop("Vercel isn't connected. Run `npx vercel login`, then try again.")

// 3. A new database password on every run, because Supabase never shows the old one.
const password = randomBytes(24).toString('hex')
await supabase('PATCH', '/database/password', { password })
const poolers = await supabase<{ database_type?: string; db_user: string; db_host: string; db_name: string }[]>('GET', '/config/database/pooler')
const pooler = poolers.find((item) => item.database_type === 'PRIMARY') ?? poolers[0] ?? stop('Supabase gave no database address.')
const database = (port: number) => `postgres://${pooler.db_user}:${password}@${pooler.db_host}:${port}/${pooler.db_name}`

const keys = await supabase<{ type?: string; api_key?: string }[]>('GET', '/api-keys?reveal=true')
const key = (type: string) => keys.find((item) => item.type === type)?.api_key ?? stop(`The project has no ${type} API key. Make one under Settings, API Keys.`)

const settings: Record<string, string> = {
  ...shared,
  APP_NAME: name,
  DATABASE_URL: database(6543), // shares connections between many short-lived functions
  DIRECT_DATABASE_URL: database(5432), // migrations need one steady connection
  AUTH_URL: `https://${flags.project}.supabase.co/auth/v1`,
  AUTH_PUBLISHABLE_KEY: key('publishable'),
  AUTH_SECRET_KEY: key('secret'),
  CRON_SECRET: randomBytes(32).toString('hex'),
}
for (const [setting, value] of Object.entries(settings)) {
  if (!run(['vercel@latest', 'env', 'add', setting, 'production', '--force'], { input: value })) stop(`Vercel didn't save ${setting}. Run this again.`)
}

console.log(`
Done. The database password is new, so the site needs a fresh deploy. Two things left:
  1. Deploy:  npx vercel deploy --prod
  2. In Vercel, add the domain ${new URL(flags.url!).hostname} to the qr-universe project.
For Google sign-in on the website, also add ${flags.url} as an authorized JavaScript origin:
  https://console.cloud.google.com/apis/credentials?project=${app.FIREBASE_PROJECT_ID ?? ''}`)
