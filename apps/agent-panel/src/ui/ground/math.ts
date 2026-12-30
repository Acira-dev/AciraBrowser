// SPDX-License-Identifier: AGPL-3.0-only
// The panel's ground, the arithmetic (pure: tested on arrays, no canvas). Owner: an earlier pass (the founder's try build 19, 10 Dec: the ground was
// a mosaic). The cause, measured: the browser held the picture near black and THEN encoded it as a small lossy WebP, so most 4 x 4 blocks of the coder
// kept one flat colour, and the panel stretched that 160 x 90 picture 8.4 times; on screen 7 to 11 grey levels were left over 1000 px.
// Here the panel makes its ground itself (the team's pick A, "Frame light"): no picture, the window frame's own side light from the theme's pack,
// on the frame's own colour, at the pane's own device pixels; every step in float, the words' contrast checked on every pixel, and one rounding at the
// very end, dithered with blue noise, so there is no block, no step and no band.
import { BLUE_NOISE_B64, BLUE_NOISE_SIZE } from './blueNoise'

/** Linear-light RGB, 3 floats a pixel. */
export interface Field { w: number; h: number; rgb: Float32Array }

// ---- colour ------------------------------------------------------------------------------------------------------------------------------------
export const LIN = Float32Array.from({ length: 256 }, (_, i) => { const v = i / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) })
export const encode = (l: number): number => (l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(Math.max(0, l), 1 / 2.4) - 0.055) * 255
/** sRGB encoding (0..255, float) through a table indexed by the square root of the linear value: fine where the eye is (near black), 0.01 of a code. */
const ENC_N = 4096
const ENC = Float32Array.from({ length: ENC_N + 1 }, (_, i) => encode((i / ENC_N) ** 2))
export function encodeFast(l: number): number {
  if (l <= 0) return 0
  if (l >= 1) return 255
  const x = Math.sqrt(l) * ENC_N, i = x | 0, f = x - i
  return ENC[i]! + (ENC[i + 1]! - ENC[i]!) * f
}
export const luminance = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b
/** OKLab (Ottosson) from linear sRGB, and back. */
export function toLab(r: number, g: number, b: number): [number, number, number] {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]
}
export function fromLab(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
}
/** An OKLab colour into sRGB's gamut by lowering its chroma (hue and lightness kept), as linear RGB. */
export function labToLinear(L: number, a: number, b: number): [number, number, number] {
  let k = 1
  for (let i = 0; i < 12; i++) {
    const [r, g, bl] = fromLab(L, a * k, b * k)
    if (r >= -1e-4 && g >= -1e-4 && bl >= -1e-4 && r <= 1.0001 && g <= 1.0001 && bl <= 1.0001) return [Math.min(1, Math.max(0, r)), Math.min(1, Math.max(0, g)), Math.min(1, Math.max(0, bl))]
    k *= 0.8
  }
  const [r, g, bl] = fromLab(L, 0, 0)
  return [Math.min(1, Math.max(0, r)), Math.min(1, Math.max(0, g)), Math.min(1, Math.max(0, bl))]
}

// ---- the holds: what the panel's words need of the ground ------------------------------------------------------------------------------------------
/** The text's luminance in each look and the contrast its ground keeps everywhere words can be (the reading sheet's bar of round 2: 8.8:1 Dark). */
export const TEXT_Y = { dark: 0.87, light: 0.016 } as const
export const BAR = { words: 8.8, header: 4.5 } as const
export const MARGIN = 1.05
/** The brightest (Dark) or darkest (Light) luminance a ground may have for `bar` against the text. */
export function boundY(bar: number, dark: boolean): number { const c = bar * MARGIN; return dark ? (TEXT_Y.dark + 0.05) / c - 0.05 : c * (TEXT_Y.light + 0.05) - 0.05 }
export function contrast(y: number, dark: boolean): number { const t = dark ? TEXT_Y.dark : TEXT_Y.light; return (Math.max(y, t) + 0.05) / (Math.min(y, t) + 0.05) }

// ---- to the screen: smooth upsampling (cubic B-spline: no overshoot, no visible sample grid) and one dithered rounding -------------------------------
let noise: Uint8Array | null = null
export function blueNoise(): Uint8Array {
  if (noise) return noise
  const s = typeof atob === 'function' ? atob(BLUE_NOISE_B64) : Buffer.from(BLUE_NOISE_B64, 'base64').toString('binary')
  noise = Uint8Array.from(s, ch => ch.charCodeAt(0))
  return noise
}
const bspline = (t: number, out: Float32Array): void => { const t2 = t * t, t3 = t2 * t; out[0] = (1 - t) ** 3 / 6; out[1] = (3 * t3 - 6 * t2 + 4) / 6; out[2] = (-3 * t3 + 3 * t2 + 3 * t + 1) / 6; out[3] = t3 / 6 }

/** A field (linear) at w x h onto W x H device pixels, encoded to sRGB and rounded once with triangular blue-noise dither of +-1 code (two samples of
 *  the tile, far apart), the same for the three channels so it reads as a fine grain of light, never as coloured speckle. `grain` (0..1 per field
 *  pixel) is the strength of the frame's own grain `tile` there. Returns RGBA. */
/** The frame's grain tile (template-layer.css url(GRAIN): RGBA, straight alpha) and how it lies on the panel's device pixels: `size` the tile's side in its
 *  own pixels, `step` device pixels per tile pixel (1 at Retina and Interface 100 %), `ox`/`oy` the panel's origin in the window's device pixels (the tile
 *  repeats from the window's corner, as the layer's does). */
export interface Tile { data: Uint8ClampedArray; size: number; step: number; ox: number; oy: number }
export function present(f: Field, W: number, H: number, grain: number | Float32Array = 0, out: Uint8ClampedArray = new Uint8ClampedArray(W * H * 4), tile: Tile | null = null): Uint8ClampedArray {
  const { w, h } = f, enc = new Float32Array(w * h * 4)
  // a smooth field: encoded before upsampling (the difference is under 0.05 of a code); the grain's strength rides as a fourth channel
  for (let i = 0; i < w * h; i++) { enc[i * 4] = encodeFast(f.rgb[i * 3]!); enc[i * 4 + 1] = encodeFast(f.rgb[i * 3 + 1]!); enc[i * 4 + 2] = encodeFast(f.rgb[i * 3 + 2]!); enc[i * 4 + 3] = typeof grain === 'number' ? grain : grain[i]! }
  const sx = w / W, sy = h / H, wx = new Float32Array(4), wy = new Float32Array(4), row = new Float32Array(W * 4), bn = blueNoise(), N = BLUE_NOISE_SIZE
  // per output column: the four source columns and their weights
  const cols = new Int32Array(W * 4), cw = new Float32Array(W * 4)
  for (let X = 0; X < W; X++) { const u = (X + 0.5) * sx - 0.5, i = Math.floor(u); bspline(u - i, wx); for (let k = 0; k < 4; k++) { cols[X * 4 + k] = Math.min(w - 1, Math.max(0, i - 1 + k)); cw[X * 4 + k] = wx[k]! } }
  // a source row widened to W (the horizontal pass), kept in a ring of eight while the output rows that need it are made (memory: eight rows, not h)
  const ring = Array.from({ length: 8 }, () => new Float32Array(W * 4)), ringOf = new Int32Array(8).fill(-1)
  const sourceRow = (yy: number): Float32Array => {
    const slot = yy & 7, r = ring[slot]!; if (ringOf[slot] === yy) return r
    for (let X = 0; X < W; X++) { let a = 0, b = 0, c = 0, g = 0; for (let k = 0; k < 4; k++) { const j = (yy * w + cols[X * 4 + k]!) * 4, q = cw[X * 4 + k]!; a += enc[j]! * q; b += enc[j + 1]! * q; c += enc[j + 2]! * q; g += enc[j + 3]! * q } r[X * 4] = a; r[X * 4 + 1] = b; r[X * 4 + 2] = c; r[X * 4 + 3] = g }
    ringOf[slot] = yy; return r
  }
  for (let Y = 0; Y < H; Y++) {
    const v = (Y + 0.5) * sy - 0.5, j0 = Math.floor(v); bspline(v - j0, wy)
    row.fill(0)
    for (let k = 0; k < 4; k++) { const r = sourceRow(Math.min(h - 1, Math.max(0, j0 - 1 + k))), q = wy[k]!; for (let i = 0; i < row.length; i++) row[i]! += r[i]! * q }
    const ny = (Y % N) * N, ny2 = ((Y + 29) % N) * N
    for (let X = 0; X < W; X++) {
      const g = row[X * 4 + 3]!, d = (bn[ny + (X % N)]! + bn[ny2 + ((X + 41) % N)]!) / 255 - 1
      const o = (Y * W + X) * 4
      let cr = row[X * 4]!, cg = row[X * 4 + 1]!, cb = row[X * 4 + 2]!
      if (tile && g > 0) { // the frame's own grain, laid as the layer lays it: the tile's speck over the colour, at the speck's alpha times the masks
        const tx = (Math.floor((tile.ox + X) / tile.step) % tile.size + tile.size) % tile.size, ty = (Math.floor((tile.oy + Y) / tile.step) % tile.size + tile.size) % tile.size, ti = (ty * tile.size + tx) * 4
        const a = (tile.data[ti + 3]! / 255) * g
        if (a > 0) { cr = tile.data[ti]! * a + cr * (1 - a); cg = tile.data[ti + 1]! * a + cg * (1 - a); cb = tile.data[ti + 2]! * a + cb * (1 - a) }
      }
      out[o] = cr + d; out[o + 1] = cg + d; out[o + 2] = cb + d; out[o + 3] = 255 // the one rounding (a clamped array rounds to the nearest)
    }
  }
  return out
}

// ---- the muted text: the panel's most muted ink (its --text-3, a colour at an opacity) must keep MUTED_BAR on the ground as it is blended there ------
export interface Muted { rgb: [number, number, number]; alpha: number }
export const MUTED_BAR = 4.5
/** Reads a CSS colour as the panel writes its tokens: #rrggbb, rgb(r g b / a) or rgba(r, g, b, a). */
export function mutedOf(css: string): Muted | null {
  const t = css.trim(), hex = /^#([0-9a-f]{6})$/i.exec(t)
  if (hex) return { rgb: [0, 2, 4].map(i => parseInt(hex[1]!.slice(i, i + 2), 16)) as [number, number, number], alpha: 1 }
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/i.exec(t)
  if (!m) return null
  const a = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1), rgb = [m[1], m[2], m[3]].map(Number) as [number, number, number]
  return rgb.every(v => v >= 0 && v <= 255) && a > 0 && a <= 1 ? { rgb, alpha: a } : null
}
/** The contrast of the muted text drawn on a ground pixel (linear RGB), blended in the encoded space as the browser blends it. */
export function mutedContrast(l: [number, number, number], m: Muted): number {
  const t = [0, 1, 2].map(c => LIN_OF(((m.rgb[c]! * m.alpha) + encode(l[c]!) * (1 - m.alpha)) / 255)) as [number, number, number]
  const yt = luminance(t[0], t[1], t[2]), yg = luminance(l[0], l[1], l[2])
  return (Math.max(yt, yg) + 0.05) / (Math.min(yt, yg) + 0.05)
}
/** The ground pixel held for the muted text: the least change (Dark: its light scaled down; Light: lifted toward white) that keeps MUTED_BAR x MARGIN. */
export function holdForMuted(l: [number, number, number], m: Muted, dark: boolean): [number, number, number] {
  const bar = MUTED_BAR * MARGIN, at = (k: number): [number, number, number] => (dark ? [l[0] * k, l[1] * k, l[2] * k] : [1 - (1 - l[0]) * k, 1 - (1 - l[1]) * k, 1 - (1 - l[2]) * k])
  if (mutedContrast(l, m) >= bar) return l
  let lo = 0, hi = 1
  for (let i = 0; i < 18; i++) { const k = (lo + hi) / 2; if (mutedContrast(at(k), m) >= bar) lo = k; else hi = k }
  return at(lo)
}

/** The least opacity at which an ink (a colour at an opacity, as the panel's quieter tokens are) keeps `bar` against every pixel of a ground; never less than
 *  its own. The words' own ink is not changed: on the frame's light it keeps 4.5:1 and more in every theme (measured). */
export function inkFor(field: Field, ink: Muted, bar = MUTED_BAR * MARGIN): number {
  const n = field.w * field.h
  const ok = (a: number) => { for (let i = 0; i < n; i++) if (mutedContrast([field.rgb[i * 3]!, field.rgb[i * 3 + 1]!, field.rgb[i * 3 + 2]!], { ...ink, alpha: a }) < bar) return false; return true }
  if (ok(ink.alpha)) return ink.alpha
  let lo = ink.alpha, hi = 1
  for (let i = 0; i < 12; i++) { const a = (lo + hi) / 2; if (ok(a)) hi = a; else lo = a }
  return Math.ceil(hi * 100) / 100
}

// ---- the frame: what the browser paints round the sidebar (its field, its side light, its grain), painted by the panel round itself, mirrored -------
// (the founder, 11 Dec: "make it like how the sidebar is"). Every formula is the browser's own: the field is ui/frameField.ts's diagonal, the light is
// templates/bake.ts frame() laid as template-layer.css lays it (the window's whole height, under the top bar's mask, the theme's Light dial as its
// filter), the grain is the layer's own tile with its two masks (the sidebar's stretch fading before its inner edge, and bake.ts grainMask's light).
// The panel's u runs from the window's RIGHT edge (0) to the panel's inner edge (1), as the sidebar's runs from the window's left edge to its inner edge.
export interface FrameLight {
  lamps: { at: number; colour: [number, number, number]; strength: number }[]; sky: number; shadow: number; foot: number; skyC: [number, number, number]; deepC: [number, number, number]
  /** the light's bake is Light (its lamps are at half: the grain's mask reads the pack's full strengths) */ bakeLight: boolean
  /** the frame's own colours (#rrggbb), its diagonal field; null when the frame is not solid */ field: string[] | null
  /** the direction the field runs, in degrees (135 corner to corner) */ angle: number
  /** the sidebar stands on the right (the field runs the other way; no mirrored light there) */ right: boolean
  lightK: number; grainK: number; lightOn: boolean
  /** the top bar's height in window pixels: the light comes in below it */ toolbar: number
}
const rgbOf = (hex: string): [number, number, number] => [parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255]
/** The line the browser sends (src/ui/agentRoom.ts frameLightLine), read strictly; null when anything in it is off. */
export function parseLight(line: string): FrameLight | null {
  if (!line || line.length > 300 || !/^[a-z0-9.,;]+$/.test(line)) return null
  const out: FrameLight = { lamps: [], sky: 0, shadow: 0, foot: 0, skyC: [1, 1, 1], deepC: [0, 0, 0], bakeLight: false, field: null, angle: 135, right: false, lightK: 1, grainK: 1, lightOn: true, toolbar: 36 }
  const n = (v: string | undefined, lo: number, hi: number) => { const x = Number(v); if (v === undefined || v === '' || !Number.isFinite(x) || x < lo || x > hi) throw new Error('light'); return x }
  const hx = (v: string | undefined) => { if (!v || !/^[0-9a-f]{6}$/.test(v)) throw new Error('light'); return v }
  try {
    for (const part of line.split(';')) {
      const kind = part[0], f = part.slice(1).split(',')
      if (kind === 'l') out.lamps.push({ at: n(f[0], 0, 1), colour: rgbOf(hx(f[1])), strength: n(f[2], 0, 1) })
      else if (kind === 's') { out.sky = n(f[0], 0, 1); out.shadow = n(f[1], 0, 1); out.foot = n(f[2], 0, 1) }
      else if (kind === 'c') { out.skyC = rgbOf(hx(f[0])); out.deepC = rgbOf(hx(f[1])) }
      else if (kind === 'b') out.bakeLight = n(f[0], 1, 1) === 1
      else if (kind === 'f') { if (f.length < 1 || f.length > 4) throw new Error('light'); out.field = f.map(c => `#${hx(c)}`) }
      else if (kind === 'a') out.angle = n(f[0], 0, 345)
      else if (kind === 'r') out.right = n(f[0], 1, 1) === 1
      else if (kind === 'k') { out.lightK = n(f[0], 0, 2); out.grainK = n(f[1], 0, 2) }
      else if (kind === 'p') out.lightOn = n(f[0], 0, 0) !== 0
      else if (kind === 't') out.toolbar = n(f[0], 0, 200)
      else return null
    }
  } catch { return null }
  return out.lamps.length ? out : null
}
/** The frame's lamps' heights (templates/bake.ts FRAME_HEIGHTS) and its grain along the light (bake.ts GRAIN_LIT, GRAIN_FULL_AT): kept in step by a test. */
export const FRAME_HEIGHTS = [0.30, 0.26, 0.19, 0.20] as const
export const GRAIN_LIT = 0.4, GRAIN_FULL_AT = 0.45
const sstep = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
const ell = (u: number, v: number, cx: number, cy: number, rx: number, ry: number): number => Math.sqrt(((u - cx) / rx) ** 2 + ((v - cy) / ry) ** 2)
const ORDER = (n: number) => [3, 0, 1, 2].filter(k => k < n).concat(Array.from({ length: n }, (_, i) => i).filter(i => i > 3))
/** A lamp's strength at (u, v) (bake.ts frame()), before its colour. */
const lampAt = (st: { at: number; strength: number }, k: number, u: number, v: number): number => { const d = ell(u, v, 1.08, st.at, 1.28, FRAME_HEIGHTS[k] ?? 0.2); return st.strength * Math.exp(-3.6 * d) * (1 - sstep(0.55, 0.95, d)) * (1 - sstep(1.75, 2.18, u)) }
/** The side light's own strength at (u, v) with the pack's full lamps (bake.ts sideLight): the grain's mask. */
export function sideLight(L: FrameLight, u: number, v: number): number {
  const full = L.bakeLight ? 2 : 1; let keep = 1
  for (const k of ORDER(L.lamps.length)) { const st = L.lamps[k]!, d = ell(u, v, 1.08, st.at, 1.28, FRAME_HEIGHTS[k] ?? 0.2); keep *= 1 - Math.min(1, Math.max(0, Math.min(1, st.strength * full) * Math.exp(-3.6 * d) * (1 - sstep(0.55, 0.95, d)))) }
  return 1 - keep
}
/** The side light laid over a colour (encoded sRGB, 0..1) at (u, v), as the layer lays bake.ts frame()'s picture: its foot, shadow, sky and lamps over each
 *  other in their order, each at its strength times `mask` (the top bar's mask and the Light dial). */
export function lightOver(c: [number, number, number], L: FrameLight, u: number, v: number, mask = 1, order = ORDER(L.lamps.length)): [number, number, number] {
  let [r, g, b] = c; const t = 1 - v
  const over = (col: [number, number, number], a: number) => { const k = Math.min(1, Math.max(0, a)) * mask; r = col[0] * k + r * (1 - k); g = col[1] * k + g * (1 - k); b = col[2] * k + b * (1 - k) }
  over(L.deepC, L.foot * Math.exp(-t / 0.085) * (1 - sstep(0.2, 0.34, t)) * (1 - sstep(1.06, 1.6, u)))
  over(L.deepC, L.shadow * (1 - sstep(0, 0.4, u)) ** 1.4)
  over(L.skyC, L.sky * sstep(0.54, 1.0, u) * (1 - sstep(1.0, 1.7, u)))
  for (const k of order) { const st = L.lamps[k]!; over(st.colour, lampAt(st, k, u, v)) }
  return [r, g, b]
}
/** Where the panel stands in the window (window pixels): the window's content size, and the panel's left, top, width and height. */
export interface Place { Ww: number; Wh: number; x0: number; y0: number; W: number; H: number }
/** The frame's field colour (encoded sRGB, 0..1) at a window point, or the base when there is no field: given by the caller (ui/frameField.ts diagonal). */
export type FieldAt = (x: number, y: number) => [number, number, number]

/**
 * The panel's ground at w x h for the place it stands: the frame's field at each point, the side light laid over it as the layer lays it (alpha by the top
 * bar's mask and the Light dial, the colours by the dial's brightness). Exactly the frame, nothing held: where its light is strong the panel's quieter
 * inks are raised instead (inkFor), so the panel and the sidebar stay one surface and every word stays readable.
 * Returns the field (linear) and the frame grain's strength per pixel (0..1: the masks and the Grain dial; present() lays the tile).
 */
export function frameGround(L: FrameLight | null, fieldAt: FieldAt, place: Place, w: number, h: number, dark: boolean): { field: Field; grain: Float32Array } {
  const rgb = new Float32Array(w * h * 3), grain = new Float32Array(w * h), unit = Math.max(1, place.Ww - place.x0)
  const lit = !!L && L.lightOn && !L.right, order = L ? ORDER(L.lamps.length) : []
  const A = L ? Math.min(1, L.lightK) : 1, B = L ? Math.max(1, L.lightK) : 1, gOp = L ? (dark ? 1 : 0.5) * L.grainK : 0
  const bright = (c: [number, number, number]): [number, number, number] => [Math.min(1, c[0] * B), Math.min(1, c[1] * B), Math.min(1, c[2] * B)]
  const deep = L ? bright(L.deepC) : ([0, 0, 0] as [number, number, number]), skyC = L ? bright(L.skyC) : ([1, 1, 1] as [number, number, number]), lamps = L ? L.lamps.map(l => ({ ...l, colour: bright(l.colour) })) : []
  for (let j = 0; j < h; j++) {
    const yWin = place.y0 + ((j + 0.5) / h) * place.H, v = yWin / place.Wh
    const T = L ? L.toolbar : 36, mask = Math.min(1, Math.max(0, (yWin - T) / (1.4 * T))) * A
    for (let i = 0; i < w; i++) {
      const xWin = place.x0 + ((i + 0.5) / w) * place.W, u = (place.Ww - xWin) / unit
      const [r, g, b] = lit && L ? lightOver(fieldAt(xWin, yWin), { ...L, deepC: deep, skyC, lamps }, u, v, mask, order) : fieldAt(xWin, yWin)
      // exactly the frame: no hold (the panel's quieter inks are raised for it instead, inkFor)
      const o = j * w + i; rgb[o * 3] = LIN_OF(r); rgb[o * 3 + 1] = LIN_OF(g); rgb[o * 3 + 2] = LIN_OF(b)
      // the frame's grain: over the stretch from the window's edge, gone before the inner edge (84 % to 97 %), thinner where it is lit
      if (lit && L) grain[o] = mask * gOp * (u <= 0.84 ? 1 : u >= 0.97 ? 0 : (0.97 - u) / 0.13) * (1 - (1 - GRAIN_LIT) * sstep(0, GRAIN_FULL_AT, sideLight(L, u, v)))
    }
  }
  return { field: { w, h, rgb }, grain }
}
const LIN_OF = (c: number): number => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))

// ---- as a picture the page paints itself (no canvas: a canvas is a layer of its own, and everything over it then needs one too) ---------------------
/** RGBA pixels (top row first) as an uncompressed 32-bit BMP (BITMAPV4HEADER, BI_BITFIELDS with masks in RGBA byte order, top-down): no encoding, no
 *  loss, one header in front of the pixels as they are. The browser decodes it in a few milliseconds. */
export function bmpOf(rgba: Uint8ClampedArray, W: number, H: number): Blob {
  const head = new DataView(new ArrayBuffer(14 + 108)), size = 14 + 108 + W * H * 4
  head.setUint8(0, 0x42); head.setUint8(1, 0x4d); head.setUint32(2, size, true); head.setUint32(10, 14 + 108, true)
  head.setUint32(14, 108, true); head.setInt32(18, W, true); head.setInt32(22, -H, true); head.setUint16(26, 1, true); head.setUint16(28, 32, true)
  head.setUint32(30, 3, true); head.setUint32(34, W * H * 4, true); head.setUint32(38, 2835, true); head.setUint32(42, 2835, true)
  head.setUint32(54, 0x000000ff, true); head.setUint32(58, 0x0000ff00, true); head.setUint32(62, 0x00ff0000, true); head.setUint32(66, 0xff000000, true)
  head.setUint32(70, 0x73524742, true) // 'sRGB'
  return new Blob([head.buffer, rgba as unknown as Uint8Array<ArrayBuffer>], { type: 'image/bmp' })
}

// ---- the ground under a piece (14.10, an earlier pass) ---------------------------------------------------------------------------------------
// A few pieces must COVER what is under them with the ground itself: the clearance round a step's icon and a progress node (it cuts the rail), the soft
// edge behind Take over / Watch (it hides the live line's end), the text on a divider, an approval's sticky answers. They painted the panel's own flat
// surface, which with a theme on stood as a slate tile on the theme's ground. The ground keeps a small copy of its own presented pixels, averaged in
// cells of CELL_CSS browser pixels, and each such piece is given the ground's mean colour under it: the ground is smooth at that size (under one
// code across a cell), so the piece and the ground round it are one surface.
export const CELL_CSS = 4
/** The presented pixels (rgba, W x H device pixels) averaged in cells of `cell` device pixels: gw x gh cells, 3 bytes each. */
export interface GroundCells { gw: number; gh: number; cell: number; rgb: Uint8Array }
export function cellsOf(px: Uint8ClampedArray, W: number, H: number, cell: number): GroundCells {
  const c = Math.max(1, Math.round(cell)), gw = Math.ceil(W / c), gh = Math.ceil(H / c), sum = new Float64Array(gw * gh * 4)
  for (let Y = 0; Y < H; Y++) {
    const row = Math.floor(Y / c) * gw
    for (let X = 0; X < W; X++) { const o = (Y * W + X) * 4, k = (row + Math.floor(X / c)) * 4; sum[k]! += px[o]!; sum[k + 1]! += px[o + 1]!; sum[k + 2]! += px[o + 2]!; sum[k + 3]! += 1 }
  }
  const rgb = new Uint8Array(gw * gh * 3)
  for (let i = 0; i < gw * gh; i++) { const n = sum[i * 4 + 3]! || 1; rgb[i * 3] = Math.round(sum[i * 4]! / n); rgb[i * 3 + 1] = Math.round(sum[i * 4 + 1]! / n); rgb[i * 3 + 2] = Math.round(sum[i * 4 + 2]! / n) }
  return { gw, gh, cell: c, rgb }
}
/** The mean colour of the cells under a box (device pixels, clamped to the ground); null when the box lies wholly outside it. */
export function groundUnder(g: GroundCells, x: number, y: number, w: number, h: number): [number, number, number] | null {
  const x0 = Math.max(0, Math.floor(x / g.cell)), y0 = Math.max(0, Math.floor(y / g.cell)), x1 = Math.min(g.gw - 1, Math.floor((x + Math.max(0, w - 1)) / g.cell)), y1 = Math.min(g.gh - 1, Math.floor((y + Math.max(0, h - 1)) / g.cell))
  if (x1 < x0 || y1 < y0) return null
  let r = 0, gg = 0, b = 0, n = 0
  for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) { const k = (j * g.gw + i) * 3; r += g.rgb[k]!; gg += g.rgb[k + 1]!; b += g.rgb[k + 2]!; n++ }
  return [Math.round(r / n), Math.round(gg / n), Math.round(b / n)]
}
