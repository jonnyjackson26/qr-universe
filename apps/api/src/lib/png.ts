import { Resvg } from '@resvg/resvg-js'

/** The SVG is always ours, and its logo is inline, so this never loads anything. */
export const renderPng = (svg: string, width: number): Uint8Array =>
  new Resvg(svg, { fitTo: { mode: 'width', value: width }, font: { loadSystemFonts: false } }).render().asPng()
