import { eq } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { html } from 'hono/html'
import { ApiError, clientIp, type Services } from '../context.ts'
import { qrCodes, reports, scans } from '../db/schema.ts'
import { maskIp } from '../lib/crypto.ts'
import { destinationFor, isDynamic, vcardFor } from '../lib/qr-types.ts'
import { allow, HOUR } from '../lib/rate-limit.ts'
import { isBot, parseUserAgent, placeFrom } from '../lib/visitor.ts'

type Row = typeof qrCodes.$inferSelect

const page = (title: string, body: unknown) => html`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="robots" content="noindex" />
    <title>${title}</title>
    <style>
      :root { color-scheme: light dark }
      body { font: 18px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 18vh auto 0; padding: 0 1.5rem }
      h1 { font-size: 1.6rem; line-height: 1.2; margin: 0 0 .75rem }
      a, button { color: inherit } button, textarea { font: inherit; padding: .6rem .9rem } textarea { width: 100%; box-sizing: border-box }
    </style>
  </head>
  <body><h1>${title}</h1>${body}</body>
</html>`

/** The public side: what a phone reaches when it scans a code. */
export function scanRoutes(services: Services) {
  const { db, env, later } = services

  async function open(c: Context, row: Row | undefined) {
    c.header('cache-control', 'no-store')
    c.header('referrer-policy', 'no-referrer')
    c.header('x-robots-tag', 'noindex')
    if (!row || !isDynamic(row.type)) {
      return c.html(page('This code doesn’t go anywhere', html`<p>It may have been deleted, or the link was typed wrong.</p>`), 404)
    }
    if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
      return c.html(
        page('This code has expired', html`<p>Is it yours? <a href="${env.PUBLIC_URL}/">Open ${env.APP_NAME}</a> in the browser you made it with and sign up. It will start working again.</p>`),
        410,
      )
    }

    const ua = c.req.header('user-agent') ?? ''
    const visitor = parseUserAgent(ua)
    if (c.req.method === 'GET' && !isBot(ua)) {
      // Saved after the reply, so nobody waits for our bookkeeping.
      later(db.insert(scans).values({ qrCodeId: row.id, ...visitor, ...placeFrom(c.req.raw.headers, env.GEO_HEADERS) }))
    }

    if (row.type === 'contact') {
      c.header('content-type', 'text/vcard; charset=utf-8')
      c.header('content-disposition', 'inline; filename="contact.vcf"')
      return c.body(vcardFor(row.data))
    }
    return c.redirect(destinationFor(row.type, row.data, visitor.os)!, 302)
  }

  const byShortCode = async (code: string) => (await db.select().from(qrCodes).where(eq(qrCodes.shortCode, code.toLowerCase())))[0]

  return new Hono()
    .get('/r/:code', async (c) => open(c, await byShortCode(c.req.param('code'))))
    // Codes printed by the first version of the site.
    .get('/api/scan/:id{[0-9a-fA-F-]{36}}', async (c) => {
      const [row] = await db.select().from(qrCodes).where(eq(qrCodes.legacyId, c.req.param('id'))).catch(() => [])
      return open(c, row)
    })
    .get('/r/:code/report', async (c) => {
      const row = await byShortCode(c.req.param('code'))
      if (!row) return open(c, undefined)
      return c.html(
        page('Report this code', html`<form method="post"><p><label>What’s wrong with it?<br /><textarea name="reason" rows="4" maxlength="1000" required></textarea></label></p><button>Send report</button></form>`),
      )
    })
    .post('/r/:code/report', async (c) => {
      if (!(await allow(db, `report:${maskIp(clientIp(c, env), env.CRON_SECRET)}`, 10, HOUR))) {
        throw new ApiError(429, 'rate_limited', 'Too many reports. Try again later.')
      }
      const row = await byShortCode(c.req.param('code'))
      const reason = String((await c.req.parseBody()).reason ?? '').trim().slice(0, 1000)
      if (!row || !reason) throw new ApiError(400, 'invalid', 'Say what is wrong with the code.')
      await db.insert(reports).values({ shortCode: row.shortCode, reason, destination: destinationFor(row.type, row.data, '') })
      return c.html(page('Thanks for telling us', html`<p>We’ll take a look.</p>`))
    })
}
