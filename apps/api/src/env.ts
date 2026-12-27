import { z } from 'zod'

const optional = z.string().trim().optional().transform((value) => value || undefined)
const list = optional.transform((value) => (value ?? '').split(',').map((item) => item.trim()).filter(Boolean))

const schema = z.object({
  /** Where people reach this server. It is printed inside every code, so choose it once. */
  PUBLIC_URL: z.url().transform((url) => url.replace(/\/+$/, '')),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().min(1),
  /** The built website. Left out, this is only an API. */
  WEB_DIR: optional,

  /** The Supabase auth server. Self-hosted: http://auth:9999. Cloud: https://<ref>.supabase.co/auth/v1 */
  AUTH_URL: z.url().transform((url) => url.replace(/\/+$/, '')),
  /** Self-hosted: the secret shared with the auth server. */
  AUTH_JWT_SECRET: optional,
  /** Supabase cloud: its publishable and secret keys. */
  AUTH_PUBLISHABLE_KEY: optional,
  AUTH_SECRET_KEY: optional,

  /** Hashes IP addresses for rate limits and protects the cleanup job. */
  CRON_SECRET: z.string().min(16),
  /** Trust X-Forwarded-For. Only turn on behind a proxy that sets it. */
  TRUST_PROXY: z.stringbool().default(false),
  /** Read the scan location from this host's headers. */
  GEO_HEADERS: z.enum(['none', 'vercel', 'cloudflare']).default('none'),

  APP_NAME: z.string().default('QR Universe'),
  BRAND_COLOR: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#111111'),

  RESEND_API_KEY: optional,
  /** An address on the domain you verified with Resend. */
  EMAIL_FROM: optional,
  TWILIO_KEY_SID: optional,
  TWILIO_KEY_SECRET: optional,
  TWILIO_VERIFY_SID: optional,

  /** Set to true when the auth server sends email some other way, like the dev mail catcher. */
  EMAIL_ENABLED: z.stringbool().optional(),

  /** The website's client ID first, then the apps'. */
  GOOGLE_CLIENT_IDS: list,
  /** iOS bundle IDs, plus the Services ID for the website. */
  APPLE_CLIENT_IDS: list,
  /** The Services ID from Apple. Turns on Apple's button on the website. List it above too. */
  APPLE_WEB_CLIENT_ID: optional,
  APPLE_TEAM_ID: optional,
  /** {"<client id>": {"keyId": "...", "p8": "<base64 of the .p8 file>"}} */
  APPLE_KEYS: optional.transform((value, ctx) => {
    if (!value) return {}
    try {
      return z.record(z.string(), z.object({ keyId: z.string(), p8: z.string() })).parse(JSON.parse(value))
    } catch {
      ctx.addIssue('APPLE_KEYS is not valid JSON')
      return z.NEVER
    }
  }),

  /** Apps that open invite links instead of the website. iOS: "<team id>.<bundle id>", separated by commas. */
  APP_LINKS_IOS: list,
  /** Android: "<package>=<SHA-256 of its signing certificate>", separated by commas. A package can be listed twice. */
  APP_LINKS_ANDROID: list,
}).refine((env) => env.AUTH_JWT_SECRET || (env.AUTH_PUBLISHABLE_KEY && env.AUTH_SECRET_KEY), {
  message: 'Set AUTH_JWT_SECRET (self-hosted) or AUTH_PUBLISHABLE_KEY and AUTH_SECRET_KEY (Supabase cloud)',
})

export type Env = z.output<typeof schema>

export function readEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = schema.safeParse(source)
  if (result.success) return result.data
  // Names and reasons only: never print the values.
  const problems = result.error.issues.map((issue) => `  ${issue.path.join('.') || 'settings'}: ${issue.message}`)
  throw new Error(`Check your settings (.env):\n${problems.join('\n')}`)
}
