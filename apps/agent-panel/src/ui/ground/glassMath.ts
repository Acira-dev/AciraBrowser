// SPDX-License-Identifier: AGPL-3.0-only
// The panel's colour from a picture of the page (ui/ground/pagePicture.ts): the picture, already blurred, is laid under a tint of the panel's own tone, and the tint gets denser until every word of the panel is readable on every
// pixel of it: 4.5:1 for the quietest ink on the brightest (Dark) or the darkest (Light) pixel, on the ground itself and on the box over it. Pure: numbers in, numbers out.
export type Rgb = readonly [number, number, number]
const lin = (v: number): number => { const s = v / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4 }
export const lum = (c: Rgb): number => .2126 * lin(c[0]) + .7152 * lin(c[1]) + .0722 * lin(c[2])
export const ratio = (a: Rgb, b: Rgb): number => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05) }
export const mix = (under: Rgb, over: Rgb, alpha: number): Rgb => [0, 1, 2].map(i => under[i]! + (over[i]! - under[i]!) * alpha) as unknown as Rgb

/** The tone the glass is tinted with, and how much of it at least (the drawing's: 74 % in Dark, 70 % in Light). */
export const TINT = { dark: { tone: [23, 24, 28] as Rgb, from: .74 }, light: { tone: [248, 249, 251] as Rgb, from: .7 } }
/** The panel's quietest ink: the ink (238 239 242 / 20 21 25) at 68 % / 70 % (parts.css --au-3); the older sheets' third ink is 58 % / 66 % and is raised to the same (design.css). */
export const INK = { dark: { ink: [238, 239, 242] as Rgb, quiet: .68 }, light: { ink: [20, 21, 25] as Rgb, quiet: .7 } }
export const WANTED = 4.6
/** What the box's glass makes of a ground pixel (parts.css .au-box, its thinnest place). */
const BOX = { dark: { over: [62, 65, 74] as Rgb, alpha: .74, dim: .62 }, light: { over: [255, 255, 255] as Rgb, alpha: .74, dim: 1.06 } }
export const boxOver = (ground: Rgb, dark: boolean): Rgb => { const b = dark ? BOX.dark : BOX.light; return mix(ground.map(v => Math.min(255, v * b.dim)) as unknown as Rgb, b.over, b.alpha) }
/** The contrast of the quietest ink on a pixel, blended as the browser blends it. */
export const quietOn = (ground: Rgb, dark: boolean): number => { const k = dark ? INK.dark : INK.light; return ratio(mix(ground, k.ink, k.quiet), ground) }

/** How dense the tint has to be for this picture (`px`: RGBA). */
export function densityFor(px: ArrayLike<number>, dark: boolean): number {
  const t = dark ? TINT.dark : TINT.light
  // the pixel that is hardest for the words: the brightest in Dark, the darkest in Light
  let worst: Rgb = t.tone, at = dark ? -1 : 2
  for (let i = 0; i + 3 < px.length; i += 4) { const c: Rgb = [px[i]!, px[i + 1]!, px[i + 2]!], y = lum(c); if (dark ? y > at : y < at) { at = y; worst = c } }
  for (let a = t.from; a < 1; a += .01) { const g = mix(worst, t.tone, a); if (quietOn(g, dark) >= WANTED && quietOn(boxOver(g, dark), dark) >= WANTED) return Math.round(a * 100) / 100 }
  return 1
}
/** Lays the tint over the picture in place; a hair of noise (under half a step) keeps the soft ramps from banding. Returns the mean colour. */
export function tintOver(px: Uint8ClampedArray, dark: boolean, alpha: number, noise: () => number = Math.random): Rgb {
  const t = (dark ? TINT.dark : TINT.light).tone, sum = [0, 0, 0]
  for (let i = 0; i + 3 < px.length; i += 4) { const n = noise() - .5; for (let k = 0; k < 3; k++) { const v = px[i + k]! + (t[k]! - px[i + k]!) * alpha; sum[k]! += v; px[i + k] = Math.round(v + n) } px[i + 3] = 255 }
  const count = Math.max(1, px.length / 4)
  return sum.map(v => Math.round(v / count)) as unknown as Rgb
}
