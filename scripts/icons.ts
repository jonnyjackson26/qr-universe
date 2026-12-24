/**
 * Draws the website's icons from one shape: the corner mark of a QR code, with
 * a yellow middle. Run `pnpm icons` after changing it, and commit the files.
 * The mobile app draws the same shape in its own scripts/app-icon-variants.js.
 */
import { writeFileSync } from 'node:fs'
import { Resvg } from '@resvg/resvg-js'

const out = new URL('../apps/web/static/', import.meta.url)

const mark = '<path fill-rule="evenodd" d="M0 0h7v7H0zM1 1v5h5V1z"/><path fill="#fc0" d="M2 2h3v3H2z"/>'

/** The mark on white. `box` is the whole width, in squares; the mark is 7 of them. */
const svg = (box: number, corner = 0) => {
  const start = (7 - box) / 2
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${start} ${start} ${box} ${box}"><rect x="${start}" y="${start}" width="${box}" height="${box}" rx="${corner}" fill="#fff"/>${mark}</svg>`
}
const png = (source: string, size: number) => new Resvg(source, { fitTo: { mode: 'width', value: size } }).render().asPng()

/** 8 squares across, so at 16, 32 and 48 pixels every edge lands on a whole pixel. */
const tab = svg(8, 1)

/** An .ico is a short list of sizes followed by the PNGs themselves. */
function ico(sizes: number[]) {
  const images = sizes.map((size) => png(tab, size))
  const head = Buffer.alloc(6 + 16 * sizes.length)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(sizes.length, 4)
  let offset = head.length
  sizes.forEach((size, i) => {
    const at = 6 + 16 * i
    head.writeUInt8(size, at)
    head.writeUInt8(size, at + 1)
    head.writeUInt16LE(1, at + 4)
    head.writeUInt16LE(32, at + 6)
    head.writeUInt32LE(images[i]!.length, at + 8)
    head.writeUInt32LE(offset, at + 12)
    offset += images[i]!.length
  })
  return Buffer.concat([head, ...images])
}

const files: Record<string, string | Buffer> = {
  'favicon.svg': tab + '\n',
  // Older browsers, bookmarks and search engines ask for this one by name.
  'favicon.ico': ico([16, 32, 48]),
  // iPhone and iPad home screens. They round the corners themselves.
  'apple-touch-icon.png': png(svg(11.4), 180),
  'icon-192.png': png(svg(8, 1), 192),
  'icon-512.png': png(svg(8, 1), 512),
  // Android cuts this one to a circle or any other shape, so it has more room around it.
  'icon-maskable-512.png': png(svg(13), 512),
}
for (const [name, content] of Object.entries(files)) writeFileSync(new URL(name, out), content)
console.log(`Wrote ${Object.keys(files).join(', ')}`)
