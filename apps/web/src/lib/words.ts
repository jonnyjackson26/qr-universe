import type { QrCode } from './api.ts'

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

export const kindName = { url: 'Link', app_store: 'App', contact: 'Contact', wifi: 'Wi-Fi' } as const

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
