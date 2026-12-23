import { contactVcard, wifiContent, type Contact, type Wifi } from '@qr-universe/qr'
import { z } from '@hono/zod-openapi'

export type QrType = 'url' | 'app_store' | 'contact' | 'wifi'

/** Adds https:// when it's missing. Only web links: no javascript:, data: or file:. */
const link = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .transform((value, ctx) => {
    const url = URL.parse(/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[^/:]+:\d+(\/|$)/.test(value) ? value : `https://${value}`)
    if (!url || !['http:', 'https:'].includes(url.protocol) || !url.hostname.includes('.') || url.username || url.password) {
      ctx.addIssue('Enter a web link, like https://example.com')
      return z.NEVER
    }
    return url.href
  })
  .openapi({ type: 'string', example: 'https://example.com/menu' })

const words = (max: number) => z.string().trim().max(max)

export const dataSchemas = {
  url: z.strictObject({ url: link }),
  app_store: z
    .strictObject({ appStoreUrl: link.optional(), playStoreUrl: link.optional(), fallbackUrl: link.optional() })
    .refine((data) => data.appStoreUrl || data.playStoreUrl || data.fallbackUrl, 'Add at least one link'),
  contact: z.strictObject({
    firstName: words(100).min(1),
    lastName: words(100).optional(),
    organization: words(200).optional(),
    title: words(200).optional(),
    phone: words(40).optional(),
    email: z.email().max(254).optional(),
    website: link.optional(),
  }),
  wifi: z
    .strictObject({
      ssid: z.string().min(1).max(32),
      password: z.string().max(63).optional(),
      security: z.enum(['WPA', 'WEP', 'nopass']).default('WPA'),
      hidden: z.boolean().default(false),
    })
    .refine((data) => data.security === 'nopass' || data.password, 'Add the network password'),
} as const

export type AppStore = { appStoreUrl?: string; playStoreUrl?: string; fallbackUrl?: string }
export type QrData = { url: string } | AppStore | Contact | Wifi

/** Wi-Fi details sit inside the picture itself, so they can't be edited, counted or expired. */
export const isDynamic = (type: QrType) => type !== 'wifi'

export const contentFor = (type: QrType, data: QrData, scanUrl: string) =>
  type === 'wifi' ? wifiContent(data as Wifi) : scanUrl

export const vcardFor = (data: QrData) => contactVcard(data as Contact)

/** Where a scan goes. App links fall back to whichever link exists. */
export function destinationFor(type: QrType, data: QrData, os: string): string | null {
  if (type === 'url') return (data as { url: string }).url
  if (type !== 'app_store') return null
  const { appStoreUrl, playStoreUrl, fallbackUrl } = data as AppStore
  const preferred = os === 'iOS' ? appStoreUrl : os === 'Android' ? playStoreUrl : undefined
  return preferred ?? fallbackUrl ?? appStoreUrl ?? playStoreUrl ?? null
}

export const linksIn = (type: QrType, data: QrData): string[] =>
  type === 'url' || type === 'app_store'
    ? Object.values(data as Record<string, string | undefined>).filter((value): value is string => !!value)
    : type === 'contact' && (data as Contact).website
      ? [(data as Contact).website!]
      : []
