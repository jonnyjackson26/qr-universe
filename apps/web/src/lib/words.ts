import type { HistoryEntry, QrCode, QrType } from './api.ts'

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

const WHAT: Partial<Record<HistoryEntry['what'], string>> = {
  name: 'name', type: 'type', url: 'link',
  appStoreUrl: 'App Store link', playStoreUrl: 'Google Play link', fallbackUrl: 'link for everyone else',
  firstName: 'first name', lastName: 'last name', organization: 'company', title: 'job title', phone: 'phone number', email: 'email address', website: 'website',
  foreground: 'color', background: 'background color', dots: 'dots', corners: 'corners', logo: 'logo',
}
const SHAPE: Record<string, string> = { square: 'square', rounded: 'soft', circle: 'round' }

function newValue({ what, to }: HistoryEntry): string {
  if (!to) return ''
  if (what === 'type') return kindName[to as QrType]
  if (what === 'foreground' || what === 'background') return to.toUpperCase()
  if (what === 'dots' || what === 'corners') return SHAPE[to] ?? to
  return what === 'website' || /url$/i.test(what) ? short(to) : to
}

/** One line of a QR code's history. The app's history.ts has the same words. */
export function historyText({ by, person, apiKey, ...entry }: HistoryEntry): string {
  const name = (who: HistoryEntry['by'], you: string) => (!who ? 'someone who deleted their account' : who.you ? you : (who.name ?? 'the owner'))
  const { what, action, to } = entry
  const role = to === 'viewer' ? 'a viewer' : to === 'editor' ? 'an editor' : 'an admin'
  const did = () => {
    if (what === 'created') return 'created this QR code'
    if (what === 'joined') return `joined as ${role}`
    if (what === 'left') return 'left'
    if (what === 'removed') return `removed ${name(person, 'you')}`
    if (what === 'role') return by && by.id === person?.id ? `became ${role}` : `made ${name(person, 'you')} ${role}`
    if (what === 'background' && to === 'transparent') return 'removed the background'
    const value = newValue({ by, person, apiKey, ...entry })
    if (action === 'removed') return `removed the ${WHAT[what]}`
    if (action === 'added') return `added the ${WHAT[what]}${value && ` ${value}`}`
    return `changed the ${WHAT[what]}${value && ` to ${value}`}`
  }
  const text = `${name(by, 'you')} ${did()}${apiKey ? ' with an API key' : ''}`
  // Names stay the way people wrote them.
  return by && !by.you && by.name ? text : text[0]!.toUpperCase() + text.slice(1)
}

/** Today, Yesterday or the date, with its year if that's not this one. */
export function historyDay(iso: string, now = new Date()): string {
  const date = new Date(iso)
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (date.toDateString() === now.toDateString()) return 'Today'
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday'
  return date.toLocaleDateString(undefined, { month: 'long', day: 'numeric', ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }) })
}
export const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
