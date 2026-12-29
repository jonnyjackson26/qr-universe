import { createRoute, z } from '@hono/zod-openapi'
import { DEFAULT_STYLE, renderSvg, styleWarnings, type QrStyle } from '@qr-universe/qr'
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { ApiError, clientIp, type Services } from '../context.ts'
import { blockedHosts, qrCodes } from '../db/schema.ts'
import { canSee, findCode, type Found, Role, selectCodes } from '../lib/access.ts'
import { changesBetween, record } from '../lib/history.ts'
import { maskIp, newShortCode } from '../lib/crypto.ts'
import { renderPng } from '../lib/png.ts'
import { contentFor, dataSchemas, isDynamic, linksIn, type QrData, type QrType } from '../lib/qr-types.ts'
import { allow, DAY, HOUR } from '../lib/rate-limit.ts'
import { errors, json, router, security, signedIn } from './shared.ts'

export const GUEST_DAYS = 5

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a color like #1e3a8a').transform((value) => value.toLowerCase())

const LOGO_BYTES = 150_000
const logo = z
  .string()
  .max(Math.ceil((LOGO_BYTES * 4) / 3) + 30, 'The logo is too big. Keep it under 150 KB.')
  .refine((value) => {
    const [, kind, data] = value.match(/^data:image\/(png|jpeg);base64,([a-z0-9+/]+=*)$/i) ?? []
    if (!kind || !data) return false
    const start = Buffer.from(data.slice(0, 16), 'base64').toString('hex')
    return kind.toLowerCase() === 'png' ? start.startsWith('89504e47') : start.startsWith('ffd8ff')
  }, 'The logo has to be a PNG or JPEG data URL')

const Style = z
  .strictObject({
    foreground: color,
    background: z.union([z.literal('transparent'), color]),
    dots: z.enum(['square', 'rounded', 'circle']),
    corners: z.enum(['square', 'rounded', 'circle']),
    logo: logo.nullable(),
  })
  .partial()
  .openapi('Style', { example: { foreground: '#1e3a8a', dots: 'rounded', corners: 'rounded' } })

const name = z.string().trim().min(1).max(120)
const variant = <T extends QrType>(type: T) => z.strictObject({ type: z.literal(type), data: dataSchemas[type], name: name.optional(), style: Style.optional() })

const CreateQrCode = z
  .discriminatedUnion('type', [variant('url'), variant('app_store'), variant('contact'), variant('wifi')])
  .openapi('CreateQrCode', { example: { type: 'url', data: { url: 'https://example.com/menu' }, name: 'Table menu' } })

const Type = z.enum(['url', 'app_store', 'contact', 'wifi'])

const UpdateQrCode = z
  .strictObject({
    name,
    type: Type.openapi({ description: 'A new type needs its `data` in the same request. Codes cannot change to or from `wifi`.' }),
    data: z.record(z.string(), z.unknown()),
    style: Style,
  })
  .partial()
  .openapi('UpdateQrCode')

const QrCode = z
  .object({
    id: z.uuid(),
    name: z.string(),
    type: Type,
    data: z.record(z.string(), z.unknown()),
    style: z.object({
      foreground: z.string(),
      background: z.string(),
      dots: z.string(),
      corners: z.string(),
      logo: z.string().nullable(),
    }),
    dynamic: z.boolean().openapi({ description: 'True if the type and data can change and scans are counted. Wi-Fi codes are not dynamic.' }),
    scanUrl: z.string().nullable().openapi({ example: 'https://qr-universe.com/r/abc2345' }),
    content: z.string().openapi({ description: 'The exact text inside the picture' }),
    status: z.enum(['active', 'expired']),
    expiresAt: z.iso.datetime().nullable().openapi({ description: 'Only set for guests. Signing up removes it.' }),
    scanCount: z.number().int(),
    role: Role.openapi({ description: 'What you may do. Viewers look, editors change it, admins also manage people, and only the owner can delete it.' }),
    ownerName: z.string().nullable().openapi({ description: 'Null until the owner picks a name, which happens when they first share' }),
    people: z.number().int().openapi({ description: 'How many people it is shared with, not counting the owner' }),
    warnings: z.array(z.string()).openapi({ description: 'Reasons this style might not scan' }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi('QrCode')

const Breakdown = z.array(z.object({ name: z.string().nullable(), scans: z.number().int() }))
const Stats = z
  .object({
    total: z.number().int(),
    days: z.array(z.object({ date: z.string().openapi({ example: '2026-12-23' }), scans: z.number().int() })),
    hours: z.array(z.object({ hour: z.number().int(), scans: z.number().int() })),
    countries: Breakdown,
    cities: Breakdown,
    devices: Breakdown,
    systems: Breakdown,
    browsers: Breakdown,
  })
  .openapi('Stats')

const params = z.object({ id: z.uuid().openapi({ param: { name: 'id', in: 'path' } }) })

const isTimeZone = (value: string) => {
  try {
    return !!new Intl.DateTimeFormat('en', { timeZone: value })
  } catch {
    return false
  }
}

export function qrCodeRoutes(services: Services) {
  const { db, env } = services
  const scanUrl = (shortCode: string) => `${env.PUBLIC_URL}/r/${shortCode}`

  const present = ({ row, scanCount, role, ownerName, people }: Found): z.input<typeof QrCode> => {
    const dynamic = isDynamic(row.type)
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      data: row.data as Record<string, unknown>,
      style: { ...row.style, logo: row.style.logo ?? null },
      dynamic,
      scanUrl: dynamic ? scanUrl(row.shortCode) : null,
      content: contentFor(row.type, row.data, scanUrl(row.shortCode)),
      status: row.expiresAt && row.expiresAt.getTime() <= Date.now() ? 'expired' : 'active',
      expiresAt: row.expiresAt?.toISOString() ?? null,
      scanCount,
      role,
      ownerName,
      people,
      warnings: styleWarnings(row.style),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }
  }

  async function checkLinks(type: QrType, data: QrData) {
    const hosts = linksIn(type, data).map((link) => new URL(link).hostname.replace(/\.$/, ''))
    if (!hosts.length) return
    if (hosts.includes(new URL(env.PUBLIC_URL).hostname)) {
      throw new ApiError(400, 'own_link', 'A code cannot point back at this site.')
    }
    // example.co.uk also matches a block on co.uk, so block whole hosts with care.
    const candidates = hosts.flatMap((host) => host.split('.').map((_, i, parts) => parts.slice(i).join('.')))
    const [blocked] = await db.select().from(blockedHosts).where(inArray(blockedHosts.host, candidates)).limit(1)
    if (blocked) throw new ApiError(400, 'blocked_link', 'That site is blocked here.')
  }

  const defaultName = (type: QrType, data: QrData) => {
    if (type === 'url') return new URL((data as { url: string }).url).hostname.replace(/^www\./, '')
    if (type === 'wifi') return `Wi-Fi: ${(data as { ssid: string }).ssid}`
    if (type === 'contact') return Object.entries(data).filter(([key]) => /^(first|last)Name$/.test(key)).map(([, value]) => value).join(' ')
    return 'App download'
  }

  const app = router()
  app.use('/*', signedIn(services))

  app.openapi(
    createRoute({
      method: 'post', path: '/', tags: ['QR codes'], security,
      summary: 'Create a QR code',
      description: 'Links, app downloads and contacts can be edited after printing, and changed into one another. Wi-Fi details go inside the picture, so those codes cannot be edited or counted.',
      request: { body: { required: true, content: { 'application/json': { schema: CreateQrCode } } } },
      responses: { 201: json(QrCode, 'Created'), ...errors },
    }),
    async (c) => {
      const actor = c.get('actor')
      const { type, data, style, name: given } = c.req.valid('json')
      const ok = actor.guest
        ? (await allow(db, `create:${actor.userId}`, 20, DAY)) &&
          (await allow(db, `create:${maskIp(clientIp(c, env), env.CRON_SECRET)}`, 40, DAY))
        : await allow(db, `create:${actor.userId}`, 500, HOUR)
      if (!ok) throw new ApiError(429, 'rate_limited', actor.guest ? 'That is a lot of codes. Sign up to make more.' : 'Too many new codes. Try again in an hour.')
      await checkLinks(type, data)

      const values = {
        ownerId: actor.userId,
        name: (given ?? defaultName(type, data)).slice(0, 120),
        type,
        data,
        style: { ...DEFAULT_STYLE, ...style } as QrStyle,
        expiresAt: actor.guest ? new Date(Date.now() + GUEST_DAYS * DAY * 1000) : null,
      }
      for (let attempt = 0; attempt < 5; attempt++) {
        const row = await db.transaction(async (tx) => {
          const [made] = await tx.insert(qrCodes).values({ ...values, shortCode: newShortCode() }).onConflictDoNothing({ target: qrCodes.shortCode }).returning()
          if (made) await record(tx, made.id, actor, [{ what: 'created' }])
          return made
        })
        if (row) return c.json(present(await findCode(db, row.id, actor.userId)), 201)
      }
      throw new Error('Could not find a free short code')
    },
  )

  app.openapi(
    createRoute({
      method: 'get', path: '/', tags: ['QR codes'], security,
      summary: 'List your QR codes, newest first',
      description: 'Includes the ones other people share with you. `role` tells them apart.',
      request: {
        query: z.object({
          limit: z.coerce.number().int().min(1).max(100).default(50),
          cursor: z.string().optional().openapi({ description: 'nextCursor from the previous page' }),
        }),
      },
      responses: { 200: json(z.object({ items: z.array(QrCode), nextCursor: z.string().nullable() }), 'One page'), 400: errors[400], 401: errors[401] },
    }),
    async (c) => {
      const { limit, cursor } = c.req.valid('query')
      let after: SQL | undefined
      if (cursor) {
        // Postgres keeps microseconds and JavaScript doesn't, so look the row up instead of trusting its time.
        if (!z.uuid().safeParse(cursor).success) throw new ApiError(400, 'invalid', 'cursor: use nextCursor from the previous page')
        after = sql`(${qrCodes.createdAt}, ${qrCodes.id}) < (select created_at, id from app.qr_codes where id = ${cursor})`
      }
      const { userId } = c.get('actor')
      const rows = await selectCodes(db, userId)
        .where(and(canSee(db, userId), after))
        .orderBy(desc(qrCodes.createdAt), desc(qrCodes.id))
        .limit(limit + 1)
      const page = rows.slice(0, limit)
      return c.json({ items: page.map(present), nextCursor: rows.length > limit ? page.at(-1)!.row.id : null }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get', path: '/{id}', tags: ['QR codes'], security, summary: 'Get a QR code',
      request: { params }, responses: { 200: json(QrCode, 'The QR code'), 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      return c.json(present(await findCode(db, c.req.valid('param').id, c.get('actor').userId)), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'patch', path: '/{id}', tags: ['QR codes'], security,
      summary: 'Edit a QR code',
      description: 'Send only what changes. New `data` replaces the old `data`; `style` is merged. To change the type, send `type` and its `data` together. Printed codes follow right away, and keep their scans.',
      request: {
        params,
        body: {
          required: true,
          content: {
            'application/json': {
              schema: UpdateQrCode,
              examples: {
                destination: { summary: 'Change where a link goes', value: { data: { url: 'https://example.com/new-menu' } } },
                type: {
                  summary: 'Turn a link into an app download',
                  value: { type: 'app_store', data: { appStoreUrl: 'https://apps.apple.com/app/id123456789', fallbackUrl: 'https://example.com' } },
                },
              },
            },
          },
        },
      },
      responses: { 200: json(QrCode, 'Saved'), ...errors },
    }),
    async (c) => {
      const actor = c.get('actor')
      const found = await findCode(db, c.req.valid('param').id, actor.userId, 'editor')
      const { row } = found
      const body = c.req.valid('json')
      const type = body.type ?? row.type
      let data: QrData | undefined
      if (body.data || type !== row.type) {
        if (!isDynamic(row.type) || !isDynamic(type)) {
          throw new ApiError(400, 'not_editable', 'Wi-Fi details are inside the picture. Make a new code instead, and reprint it.')
        }
        if (!body.data) throw new ApiError(400, 'invalid', 'data: Send the data for the new type too')
        const parsed = dataSchemas[type].safeParse(body.data)
        if (!parsed.success) {
          const issue = parsed.error.issues[0]!
          throw new ApiError(400, 'invalid', `${['data', ...issue.path].join('.')}: ${issue.message}`)
        }
        data = parsed.data
        await checkLinks(type, data)
      }
      if (!body.name && !data && !body.style) return c.json(present(found), 200)
      const saved = await db.transaction(async (tx) => {
        // Locked, so two edits at once each see what the other did.
        const [before] = await tx.select().from(qrCodes).where(eq(qrCodes.id, row.id)).for('update')
        if (!before) return
        const [after] = await tx
          .update(qrCodes)
          // Always written as a pair, so two edits at once can't leave one type with another's data.
          .set({ name: body.name, ...(data && { type, data }), style: body.style && ({ ...before.style, ...body.style } as QrStyle) })
          .where(eq(qrCodes.id, row.id))
          .returning()
        await record(tx, row.id, actor, changesBetween(before, after!))
        return after
      })
      if (!saved) throw new ApiError(404, 'not_found', 'There is no QR code with that ID.')
      return c.json(present({ ...found, row: saved }), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete', path: '/{id}', tags: ['QR codes'], security,
      summary: 'Delete a QR code, its scans and its history',
      description: 'Printed copies stop working, for everyone it is shared with. This cannot be undone, and only the owner can do it.',
      request: { params }, responses: { 204: { description: 'Deleted' }, 401: errors[401], 403: errors[403], 404: errors[404] },
    }),
    async (c) => {
      const { row } = await findCode(db, c.req.valid('param').id, c.get('actor').userId, 'owner')
      await db.delete(qrCodes).where(eq(qrCodes.id, row.id))
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'get', path: '/{id}/image', tags: ['QR codes'], security,
      summary: 'Download the picture',
      request: {
        params,
        query: z.object({
          format: z.enum(['svg', 'png']).default('svg').openapi({ description: 'SVG stays sharp at any print size' }),
          size: z.coerce.number().int().min(64).max(4096).default(1024).openapi({ description: 'Width in pixels' }),
        }),
      },
      responses: {
        200: {
          description: 'The picture',
          content: { 'image/svg+xml': { schema: z.string() }, 'image/png': { schema: z.string().openapi({ format: 'binary' }) } },
        },
        400: errors[400], 401: errors[401], 404: errors[404],
      },
    }),
    async (c) => {
      const { row } = await findCode(db, c.req.valid('param').id, c.get('actor').userId)
      const { format, size } = c.req.valid('query')
      const svg = renderSvg(contentFor(row.type, row.data, scanUrl(row.shortCode)), row.style, size)
      const headers = {
        'content-type': format === 'svg' ? 'image/svg+xml' : 'image/png',
        'content-disposition': `inline; filename="qr-${row.shortCode}.${format}"`,
        'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'",
        'cache-control': 'private, no-cache',
      }
      return new Response(format === 'svg' ? svg : (renderPng(svg, size) as BodyInit), { headers }) as never
    },
  )

  app.openapi(
    createRoute({
      method: 'get', path: '/{id}/stats', tags: ['QR codes'], security,
      summary: 'Count scans over time and by place and device',
      request: {
        params,
        query: z.object({
          days: z.coerce.number().int().min(1).max(366).default(30),
          timezone: z.string().refine(isTimeZone, 'Use a time zone like America/Denver').default('UTC'),
        }),
      },
      responses: { 200: json(Stats, 'Scans in the last `days` days'), 400: errors[400], 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      const { row } = await findCode(db, c.req.valid('param').id, c.get('actor').userId)
      const { days, timezone } = c.req.valid('query')
      const local = sql`(scanned_at at time zone ${timezone}::text)`
      const today = sql`(now() at time zone ${timezone}::text)::date`
      const inRange = sql`qr_code_id = ${row.id} and scanned_at >= ((${today} - ${days - 1}::int)::timestamp at time zone ${timezone}::text)`
      const top = (column: string) =>
        db.execute<{ name: string | null; scans: number }>(
          sql`select ${sql.identifier(column)} as name, count(*)::int as scans from app.scans where ${inRange} group by 1 order by 2 desc, 1 limit 20`,
        )
      const [perDay, perHour, countries, cities, devices, systems, browsers] = await Promise.all([
        db.execute<{ date: string; scans: number }>(sql`
          select to_char(day, 'YYYY-MM-DD') as date, coalesce(found.scans, 0)::int as scans
          from generate_series((${today} - ${days - 1}::int)::timestamp, ${today}::timestamp, interval '1 day') as day
          left join (select ${local}::date as d, count(*) as scans from app.scans where ${inRange} group by 1) found on found.d = day::date
          order by day`),
        db.execute<{ hour: number; scans: number }>(sql`
          select hour::int, coalesce(found.scans, 0)::int as scans from generate_series(0, 23) as hour
          left join (select extract(hour from ${local})::int as h, count(*) as scans from app.scans where ${inRange} group by 1) found on found.h = hour
          order by hour`),
        top('country'), top('city'), top('device'), top('os'), top('browser'),
      ])
      return c.json(
        {
          total: perDay.reduce((sum, day) => sum + day.scans, 0),
          days: [...perDay], hours: [...perHour], countries: [...countries], cities: [...cities],
          devices: [...devices], systems: [...systems], browsers: [...browsers],
        },
        200,
      )
    },
  )

  return app
}
