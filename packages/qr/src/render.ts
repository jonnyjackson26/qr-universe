import { encode } from 'uqr'

export type QrStyle = {
  /** Hex color of the dark squares. */
  foreground: string
  /** Hex color behind the code, or "transparent". */
  background: string
  dots: 'square' | 'rounded' | 'circle'
  corners: 'square' | 'rounded' | 'circle'
  /** A PNG or JPEG data URL drawn in the middle. */
  logo?: string | null
}

export const DEFAULT_STYLE: QrStyle = {
  foreground: '#000000',
  background: '#ffffff',
  dots: 'square',
  corners: 'square',
  logo: null,
}

/** Clear space around the code, in squares. Scanners expect 4. */
const MARGIN = 4
/** The logo covers this share of the width. High error correction absorbs it. */
const LOGO_SHARE = 0.2

const n = (value: number) => String(Math.round(value * 1000) / 1000)

const square = (x: number, y: number, size: number, radius: number) => {
  if (!radius) return `M${n(x)} ${n(y)}h${n(size)}v${n(size)}h${n(-size)}z`
  const r = Math.min(radius, size / 2)
  const side = size - 2 * r
  const arc = (dx: number, dy: number) => `a${n(r)} ${n(r)} 0 0 1 ${n(dx)} ${n(dy)}`
  return (
    `M${n(x + r)} ${n(y)}h${n(side)}${arc(r, r)}v${n(side)}${arc(-r, r)}` +
    `h${n(-side)}${arc(-r, -r)}v${n(-side)}${arc(r, -r)}z`
  )
}

/** Draws a code as an SVG string. Works in browsers, React Native and Node. */
export function renderSvg(content: string, style: Partial<QrStyle> = {}, pixels = 512): string {
  const { foreground, background, dots, corners, logo } = { ...DEFAULT_STYLE, ...style }
  for (const color of [foreground, background]) {
    if (color !== 'transparent' && !/^#[0-9a-f]{6}$/i.test(color)) throw new Error(`Invalid color: ${color}`)
  }
  if (logo && !/^data:image\/(png|jpeg);base64,[a-z0-9+/=]+$/i.test(logo)) throw new Error('Invalid logo')

  const { data, size } = encode(content, { ecc: logo ? 'H' : 'M', border: 0 })
  const total = size + MARGIN * 2

  const isCorner = (x: number, y: number) => (x < 7 && (y < 7 || y >= size - 7)) || (x >= size - 7 && y < 7)
  const logoSize = Math.floor(size * LOGO_SHARE)
  const logoStart = (size - logoSize) / 2
  const underLogo = (x: number, y: number) =>
    !!logo &&
    x + 1 > logoStart && x < logoStart + logoSize &&
    y + 1 > logoStart && y < logoStart + logoSize

  let path = ''
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!data[y]?.[x] || isCorner(x, y) || underLogo(x, y)) continue
      // Round dots are drawn at full width, so they stay easy to scan.
      const radius = dots === 'circle' ? 0.5 : dots === 'rounded' ? 0.3 : 0
      path += square(x + MARGIN, y + MARGIN, 1, radius)
    }
  }

  const [outer, hole, inner] = corners === 'circle' ? [3.5, 2.5, 1.5] : corners === 'rounded' ? [2, 1.2, 0.8] : [0, 0, 0]
  let eyes = ''
  for (const [x, y] of [[0, 0], [size - 7, 0], [0, size - 7]] as const) {
    const [left, top] = [x + MARGIN, y + MARGIN]
    eyes += square(left, top, 7, outer!) + square(left + 1, top + 1, 5, hole!) + square(left + 2, top + 2, 3, inner!)
  }

  const crisp = dots === 'square' && corners === 'square' ? ' shape-rendering="crispEdges"' : ''
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${pixels}" height="${pixels}" viewBox="0 0 ${total} ${total}">` +
    (background === 'transparent' ? '' : `<rect width="${total}" height="${total}" fill="${background}"/>`) +
    `<path fill="${foreground}"${crisp} d="${path}"/>` +
    `<path fill="${foreground}" fill-rule="evenodd"${crisp} d="${eyes}"/>` +
    (logo
      ? `<image href="${logo}" x="${n(logoStart + MARGIN)}" y="${n(logoStart + MARGIN)}" ` +
        `width="${logoSize}" height="${logoSize}" preserveAspectRatio="xMidYMid meet"/>`
      : '') +
    '</svg>'
  )
}

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const value = parseInt(hex.slice(i, i + 2), 16) / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Reasons a style might not scan. Show these before someone prints it. */
export function styleWarnings(style: Partial<QrStyle>): string[] {
  const { foreground, background } = { ...DEFAULT_STYLE, ...style }
  if (background === 'transparent') return ['Place this on a plain, light background or it may not scan.']
  const [dark, light] = [luminance(foreground), luminance(background)]
  if (dark > light) return ['The QR code is lighter than its background. Many phones cannot scan that.']
  if ((light + 0.05) / (dark + 0.05) < 4) return ['The colors are too similar to scan reliably.']
  return []
}
