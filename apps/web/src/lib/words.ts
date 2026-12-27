import type { QrCode, QrType } from './api.ts'

const number = new Intl.NumberFormat()
export const count = (value: number, one: string, many = `${one}s`) => `${number.format(value)} ${value === 1 ? one : many}`
export const day = (iso: string) => new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric' }).format(new Date(iso))

const short = (link: string) => link.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')

/** What a phone shows when it finds this code. */
export function destination({ type, data }: Pick<QrCode, 'type' | 'data'>): string {
  if (type === 'url') return short(data.url)
  if (type === 'wifi') return `Join “${data.ssid}”`
  if (type === 'contact') return [data.firstName, data.lastName].filter(Boolean).join(' ')
  return short(data.appStoreUrl ?? data.playStoreUrl ?? data.fallbackUrl)
}

export const roleName = { viewer: 'Viewer', editor: 'Editor', admin: 'Admin', owner: 'Owner' } as const

export const kindName = { url: 'Link', app_store: 'App', contact: 'Contact', wifi: 'Wi-Fi' } as const

/** The kinds that can change into one another. Wi-Fi can't: its details are inside the picture. */
export const switchable = ['url', 'app_store', 'contact'] as const

/** What the new type can use from the old one: its link. The app has the same rules in its words.ts. */
export function carryOver(from: QrType, data: Record<string, any>, to: QrType): Record<string, any> {
  const link = String((from === 'app_store' ? data.fallbackUrl || data.appStoreUrl || data.playStoreUrl : from === 'contact' ? data.website : data.url) ?? '').trim()
  if (!link) return {}
  if (to === 'url') return { url: link }
  if (to === 'contact') return { website: link }
  if (to !== 'app_store') return {}
  if (/^(https?:\/\/)?(apps|itunes)\.apple\.com\//i.test(link)) return { appStoreUrl: link }
  return /^(https?:\/\/)?play\.google\.com\//i.test(link) ? { playStoreUrl: link } : { fallbackUrl: link }
}

/** The same rules as the server, to say "ready" while someone types. */
export function looksLikeLink(value: string): boolean {
  const text = value.trim()
  if (!text || /\s/.test(text)) return false
  const url = URL.parse(/^https?:\/\//i.test(text) ? text : `https://${text}`)
  return !!url && /^[^.].*\.[a-z0-9-]{2,}$/i.test(url.hostname) && !/^[a-z][a-z0-9+.-]*:(?!\/\/|\d)/i.test(text)
}

/** Numbers without a country code are read as US numbers. */
export function toPhone(text: string): string {
  const digits = text.replace(/\D/g, '')
  return !text.trim().startsWith('+') && digits.length === 10 ? `+1${digits}` : `+${digits}`
}
