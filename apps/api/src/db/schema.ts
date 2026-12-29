import { sql } from 'drizzle-orm'
import { bigint, bigserial, boolean, check, index, integer, jsonb, pgSchema, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import type { QrStyle } from '@qr-universe/qr'
import type { HistoryKind } from '../lib/history.ts'
import type { QrData, QrType } from '../lib/qr-types.ts'

/**
 * Everything lives in its own schema. Supabase cloud serves the `public` schema
 * over the internet, and this one is never exposed: only the API reads it.
 */
export const app = pgSchema('app')

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()

export const qrCodes = app.table(
  'qr_codes',
  {
    id: uuid().primaryKey().defaultRandom(),
    /** The part after /r/. Printed, so it never changes. */
    shortCode: text('short_code').notNull().unique(),
    /** The ID used by the old site, so codes printed before the rebuild keep working. */
    legacyId: uuid('legacy_id').unique(),
    ownerId: uuid('owner_id').notNull(),
    name: text().notNull(),
    type: text().$type<QrType>().notNull(),
    data: jsonb().$type<QrData>().notNull(),
    style: jsonb().$type<QrStyle>().notNull(),
    /** Set for guests only. Scans stop here; the code is deleted 25 days later. */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    index('qr_codes_owner_idx').on(t.ownerId, t.createdAt, t.id),
    index('qr_codes_expires_idx').on(t.expiresAt).where(sql`${t.expiresAt} is not null`),
  ],
)

/** People a QR code is shared with. Its owner isn't in here: see `ownerId`. */
export const qrCodePeople = app.table(
  'qr_code_people',
  {
    qrCodeId: uuid('qr_code_id').notNull().references(() => qrCodes.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    role: text().$type<'viewer' | 'editor' | 'admin'>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.qrCodeId, t.userId] }),
    index('qr_code_people_user_idx').on(t.userId),
    check('qr_code_people_role', sql`${t.role} in ('viewer', 'editor', 'admin')`),
  ],
)

/** Links that let people in. The token is kept as is, so a link can be copied again later. */
export const invites = app.table(
  'invites',
  {
    id: uuid().primaryKey().defaultRandom(),
    qrCodeId: uuid('qr_code_id').notNull().references(() => qrCodes.id, { onDelete: 'cascade' }),
    token: text().notNull().unique(),
    role: text().$type<'viewer' | 'editor'>().notNull(),
    /** Null for any number of people. */
    maxUses: integer('max_uses'),
    uses: integer().notNull().default(0),
    /** Null for never. */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    /** Null once they delete their account. */
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
  },
  (t) => [index('invites_code_idx').on(t.qrCodeId), check('invites_role', sql`${t.role} in ('viewer', 'editor')`)],
)

/** The name people see when they share a QR code with you. Asked for the first time you share or join. */
export const profiles = app.table('profiles', {
  userId: uuid('user_id').primaryKey(),
  name: text().notNull(),
  createdAt: createdAt(),
})

/** What happened to a QR code and the people on it. Kept as long as the QR code. */
export const history = app.table(
  'history',
  {
    id: bigserial({ mode: 'number' }).primaryKey(),
    qrCodeId: uuid('qr_code_id').notNull().references(() => qrCodes.id, { onDelete: 'cascade' }),
    /** Who did it. Null once they delete their account. */
    userId: uuid('user_id'),
    /** Who it happened to, if it's about a person. Null once they delete their account. */
    personId: uuid('person_id'),
    viaKey: boolean('via_key').notNull().default(false),
    what: text().$type<HistoryKind>().notNull(),
    /** Not shown anywhere yet. Kept so a change can be undone one day. For a type, JSON with its details. */
    before: text(),
    after: text(),
    createdAt: createdAt(),
  },
  (t) => [index('history_code_idx').on(t.qrCodeId, t.id), index('history_user_idx').on(t.userId), index('history_person_idx').on(t.personId)],
)

/** No IP addresses or coordinates, on purpose. */
export const scans = app.table(
  'scans',
  {
    id: bigserial({ mode: 'number' }).primaryKey(),
    qrCodeId: uuid('qr_code_id').notNull().references(() => qrCodes.id, { onDelete: 'cascade' }),
    scannedAt: timestamp('scanned_at', { withTimezone: true }).notNull().defaultNow(),
    country: text(),
    region: text(),
    city: text(),
    device: text().notNull(),
    os: text().notNull(),
    browser: text().notNull(),
  },
  (t) => [index('scans_code_time_idx').on(t.qrCodeId, t.scannedAt)],
)

export const apiKeys = app.table(
  'api_keys',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    name: text().notNull(),
    /** The start of the key, to tell keys apart. The key itself is only stored hashed. */
    prefix: text().notNull(),
    keyHash: text('key_hash').notNull().unique(),
    access: text().$type<'read' | 'write'>().notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('api_keys_user_idx').on(t.userId), check('api_keys_access', sql`${t.access} in ('read', 'write')`)],
)

/** Codes for adding an email or phone to an account. Rows double as the send limit. */
export const linkCodes = app.table(
  'link_codes',
  {
    id: bigserial({ mode: 'number' }).primaryKey(),
    userId: uuid('user_id').notNull(),
    channel: text().$type<'email' | 'phone'>().notNull(),
    target: text().notNull(),
    /** Null for phones: Twilio checks those. */
    codeHash: text('code_hash'),
    attempts: integer().notNull().default(0),
    createdAt: createdAt(),
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (t) => [index('link_codes_user_idx').on(t.userId, t.createdAt)],
)

export const rateLimits = app.table(
  'rate_limits',
  {
    key: text().notNull(),
    windowStart: bigint('window_start', { mode: 'number' }).notNull(),
    count: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
)

/** Destinations nobody may point a code at. Covers subdomains too. */
export const blockedHosts = app.table('blocked_hosts', {
  host: text().primaryKey(),
  reason: text(),
  createdAt: createdAt(),
})

export const reports = app.table('reports', {
  id: bigserial({ mode: 'number' }).primaryKey(),
  shortCode: text('short_code').notNull(),
  /** What the code pointed at when it was reported. */
  destination: text(),
  reason: text().notNull(),
  createdAt: createdAt(),
})
