import { swaggerUI } from '@hono/swagger-ui'
import { OpenAPIHono } from '@hono/zod-openapi'
import { sql } from 'drizzle-orm'
import type { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import { accountFunctions } from './auth/account.ts'
import { codeEmail } from './auth/email.ts'
import { authProxy } from './auth/proxy.ts'
import { cleanUp } from './cleanup.ts'
import { ApiError, type AppEnv, type Services } from './context.ts'
import { sameSecret } from './lib/crypto.ts'
import { apiKeyRoutes, meRoutes } from './routes/account.ts'
import { appLinkRoutes } from './routes/app-links.ts'
import { historyRoutes } from './routes/history.ts'
import { qrCodeRoutes } from './routes/qr-codes.ts'
import { inviteRoutes, peopleRoutes } from './routes/sharing.ts'
import { scanRoutes } from './routes/scan.ts'

export function createApp(services: Services, website?: Hono) {
  const { env, db } = services
  const app = new OpenAPIHono<AppEnv>()

  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ error: { code: error.code, message: error.message } }, error.status)
    if (error instanceof HTTPException) {
      return c.json({ error: { code: error.status === 413 ? 'too_large' : 'invalid', message: error.message || 'Invalid request' } }, error.status)
    }
    console.error(error)
    return c.json({ error: { code: 'server_error', message: 'Something went wrong on our side.' } }, 500)
  })
  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'Nothing here.' } }, 404))

  app.use('/*', async (c, next) => {
    await next()
    c.res.headers.set('x-content-type-options', 'nosniff')
    c.res.headers.set('x-frame-options', 'DENY')
  })
  // Sign-in uses headers, never cookies, so any site may call the API.
  for (const path of ['/v1/*', '/auth/v1/*', '/functions/v1/*', '/openapi.json']) app.use(path, cors({ origin: '*', maxAge: 86400 }))
  app.use('/*', bodyLimit({ maxSize: 300_000 }))

  app.get('/health', async (c) => {
    await db.execute(sql`select 1`)
    return c.json({ ok: true })
  })

  // What the website needs to know about this copy.
  app.get('/config.json', (c) =>
    c.json({
      appName: env.APP_NAME,
      signIn: {
        email: env.EMAIL_ENABLED ?? !!(env.RESEND_API_KEY && env.EMAIL_FROM),
        phone: !!env.TWILIO_VERIFY_SID,
        googleClientId: env.GOOGLE_CLIENT_IDS[0] ?? null,
        appleClientId: env.APPLE_WEB_CLIENT_ID ?? null,
      },
    }),
  )

  app.route('/v1/qr-codes', qrCodeRoutes(services))
  app.route('/v1/qr-codes', peopleRoutes(services))
  app.route('/v1/qr-codes', historyRoutes(services))
  app.route('/v1/invites', inviteRoutes(services))
  app.route('/v1/api-keys', apiKeyRoutes(services))
  app.route('/v1/me', meRoutes(services))
  app.route('/auth/v1', authProxy(services))
  app.route('/functions/v1', accountFunctions(services))
  app.route('/', scanRoutes(services))
  app.route('/', appLinkRoutes(env))

  // The auth server reads its email template from here. Nothing in it is private.
  app.get('/internal/code-email.html', (c) => c.html(codeEmail(env).html))
  // Vercel's scheduler sends GET.
  app.on(['GET', 'POST'], '/internal/cleanup', async (c) => {
    if (!sameSecret(c.req.header('authorization') ?? '', `Bearer ${env.CRON_SECRET}`)) {
      throw new ApiError(401, 'unauthorized', 'Wrong secret.')
    }
    return c.json(await cleanUp(services))
  })

  app.openAPIRegistry.registerComponent('securitySchemes', 'apiKey', {
    type: 'http', scheme: 'bearer', description: 'An API key from your account, starting with qru_',
  })
  app.openAPIRegistry.registerComponent('securitySchemes', 'session', {
    type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'The access token of a signed-in person. Used by the website and app.',
  })
  app.doc31('/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: `${env.APP_NAME} API`,
      version: '1.0.0',
      description: 'Create QR codes, change where they go after printing, count scans, and share them with other people. Create an API key in your account, then send it as `Authorization: Bearer qru_...`.',
    },
    servers: [{ url: env.PUBLIC_URL }],
  })
  app.get('/docs', swaggerUI({ url: '/openapi.json', title: `${env.APP_NAME} API` }))

  if (website) app.route('/', website)
  return app
}
