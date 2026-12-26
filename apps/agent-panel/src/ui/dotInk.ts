// SPDX-License-Identifier: AGPL-3.0-only
// DSNB8 P8: the letter on a profile's colour dot reads at 4.5:1 on any colour the browser gives a profile (the dot's ink was always the theme's "on primary", which on a mid-blue was 3.9:1).
// The two inks are the panel's own (white and the dark on-primary), whichever contrasts more with the colour; a colour that is not a plain hex keeps the theme's ink.

const WHITE = '#ffffff', DARK = '#16181c'

function rgb(hex: string): [number, number, number] | undefined {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return undefined
  const h = m[1]!.length === 3 ? [...m[1]!].map(c => c + c).join('') : m[1]!
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}
const lum = ([r, g, b]: [number, number, number]): number => {
  const f = (c: number): number => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}
const ratio = (a: number, b: number): number => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)

/** The ink for text on this background colour, or undefined to keep the theme's. */
export function dotInk(background: string | undefined): string | undefined {
  const c = background ? rgb(background) : undefined
  if (!c) return undefined
  const l = lum(c)
  return ratio(l, lum(rgb(WHITE)!)) >= ratio(l, lum(rgb(DARK)!)) ? WHITE : DARK
}
