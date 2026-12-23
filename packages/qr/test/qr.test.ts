import { Resvg } from '@resvg/resvg-js'
import jsQRModule from 'jsqr'
import { describe, expect, it } from 'vitest'
import { contactVcard, renderSvg, styleWarnings, wifiContent, type QrStyle } from '../src/index.ts'

const jsQR = ((jsQRModule as any).default ?? jsQRModule) as typeof import('jsqr').default

function scan(svg: string) {
  const image = new Resvg(svg, { background: '#ffffff' }).render()
  return jsQR(new Uint8ClampedArray(image.pixels), image.width, image.height)?.data
}

const LOGO = `data:image/png;base64,${Buffer.from(
  new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#e11d48"/></svg>').render().asPng(),
).toString('base64')}`

describe('every style can be scanned', () => {
  const content = 'https://qr-universe.com/r/abc2345'
  for (const dots of ['square', 'rounded', 'circle'] as const)
    for (const corners of ['square', 'rounded', 'circle'] as const)
      for (const logo of [null, LOGO])
        it(`${dots} dots, ${corners} corners, ${logo ? 'logo' : 'no logo'}`, () => {
          const style: QrStyle = { foreground: '#1e3a8a', background: '#fff7ed', dots, corners, logo }
          expect(scan(renderSvg(content, style))).toBe(content)
        })

  it('transparent background', () => {
    expect(scan(renderSvg(content, { background: 'transparent' }))).toBe(content)
  })

  it('stays at 29 squares for our links', () => {
    expect(renderSvg(content)).toContain('viewBox="0 0 37 37"') // 29 + a margin of 4 on each side
  })
})

it('refuses colors and logos that could inject markup', () => {
  expect(() => renderSvg('x', { foreground: '"/><script>' })).toThrow()
  expect(() => renderSvg('x', { logo: 'https://evil.example/x.png' })).toThrow()
})

it('warns about styles that will not scan', () => {
  expect(styleWarnings({})).toEqual([])
  expect(styleWarnings({ foreground: '#ffffff', background: '#000000' })).toHaveLength(1)
  expect(styleWarnings({ foreground: '#999999', background: '#ffffff' })).toHaveLength(1)
})

it('escapes Wi-Fi and contact details', () => {
  expect(wifiContent({ ssid: 'Caf;e', password: 'a:b\\c', security: 'WPA' })).toBe('WIFI:T:WPA;S:Caf\\;e;P:a\\:b\\\\c;;')
  expect(wifiContent({ ssid: 'Open', security: 'nopass', hidden: true })).toBe('WIFI:T:nopass;S:Open;H:true;;')
  const card = contactVcard({ firstName: 'Ada', lastName: 'Lovelace', organization: 'A, B\r\nTEL:666' })
  expect(card).toContain('N:Lovelace;Ada;;;')
  expect(card).toContain('ORG:A\\, B\\nTEL:666')
})
