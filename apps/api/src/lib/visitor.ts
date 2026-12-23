import type { Env } from '../env.ts'

export type Device = { device: 'mobile' | 'tablet' | 'desktop'; os: string; browser: string }

/** Order matters: Edge, Opera and Samsung all say "Chrome", and Chrome says "Safari". */
export function parseUserAgent(ua: string): Device {
  const first = (options: [string, RegExp][], fallback = 'Other') => options.find(([, test]) => test.test(ua))?.[0] ?? fallback
  const os = first([
    ['iOS', /iPhone|iPad|iPod/],
    ['Android', /Android/],
    ['Windows', /Windows/],
    ['macOS', /Macintosh|Mac OS X/],
    ['ChromeOS', /CrOS/],
    ['Linux', /Linux/],
  ])
  const browser = first([
    ['Edge', /Edg(e|A|iOS)?\//],
    ['Opera', /OPR\/|Opera/],
    ['Samsung Internet', /SamsungBrowser/],
    ['Firefox', /Firefox|FxiOS/],
    ['Chrome', /Chrome|CriOS/],
    ['Safari', /Safari|iPhone|iPad/],
  ])
  const tablet = /iPad|Tablet/.test(ua) || (os === 'Android' && !/Mobile/.test(ua))
  return { os, browser, device: tablet ? 'tablet' : /Mobi|iPhone|iPod/.test(ua) ? 'mobile' : 'desktop' }
}

/** Link previews and crawlers open links too. They aren't people scanning a code. */
export const isBot = (ua: string) =>
  !ua || /bot\b|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|slack|discord|telegram|curl|wget|python|headless/i.test(ua)

export type Place = { country: string | null; region: string | null; city: string | null }

const GEO = {
  vercel: { country: 'x-vercel-ip-country', region: 'x-vercel-ip-country-region', city: 'x-vercel-ip-city' },
  cloudflare: { country: 'cf-ipcountry', region: 'cf-region', city: 'cf-ipcity' },
} as const

export function placeFrom(headers: Headers, source: Env['GEO_HEADERS']): Place {
  if (source === 'none') return { country: null, region: null, city: null }
  const read = (name: string) => {
    const value = headers.get(name)
    if (!value) return null
    try {
      return decodeURIComponent(value).slice(0, 100)
    } catch {
      return value.slice(0, 100)
    }
  }
  const names = GEO[source]
  return { country: read(names.country), region: read(names.region), city: read(names.city) }
}
