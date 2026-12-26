// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// The panel's ground (ui/ground/math.ts): the frame round the sidebar, painted by the panel round itself, mirrored. Its light is proved to BE the browser's
// (the same baked picture, laid over the same colour), its grain's mask the browser's, its field the browser's diagonal; no blocks, no bands, the words kept.
import { describe, expect, it } from 'vitest'
import { bake, grainMask, GRAIN_FULL_AT as B_FULL, GRAIN_LIT as B_LIT } from '@browser/templates/bake'
import { frameLightLine } from '@browser/ui/agentRoom'
import { diagColourAt, diagPlace, diagStops } from '@browser/ui/frameField'
import QO from '@browser/templates/packs/quiet-overgrowth.json'
import QO_DAY from '@browser/templates/packs/quiet-overgrowth.day.json'
import { blueNoise, bmpOf, cellsOf, encode, encodeFast, frameGround, GRAIN_FULL_AT, GRAIN_LIT, groundUnder, inkFor, lightOver, luminance, MUTED_BAR, mutedContrast, mutedOf, parseLight, present, sideLight, type Field, type FieldAt, type Place } from './math'

const fieldOf = (w: number, h: number, f: (x: number, y: number) => [number, number, number]): Field => {
  const rgb = new Float32Array(w * h * 3)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgb.set(f(x / (w - 1), y / (h - 1)), (y * w + x) * 3)
  return { w, h, rgb }
}
/** Share of the n x n blocks (on the grid) that are one flat colour: the founder's mosaic had up to 64 %. */
const flatBlocks = (px: Uint8ClampedArray, W: number, H: number, n = 4): number => {
  let flat = 0, all = 0
  for (let by = 0; by + n <= H; by += n) for (let bx = 0; bx + n <= W; bx += n) {
    all++; const o = (by * W + bx) * 4; let same = true
    for (let y = 0; y < n && same; y++) for (let x = 0; x < n && same; x++) { const i = ((by + y) * W + bx + x) * 4; same = px[i] === px[o] && px[i + 1] === px[o + 1] && px[i + 2] === px[o + 2] }
    if (same) flat++
  }
  return flat / all
}
// Quiet Overgrowth as the browser sends it: Dark (its night values), and Light (its day values: the bake the frame wears there)
const OPTS = { colours: QO.settings.frameGradient, material: 'matte', interfaceScale: 100 }
const DARK = frameLightLine(QO, true, OPTS), LIGHT = frameLightLine(QO_DAY, false, { ...OPTS, colours: QO_DAY.settings.frameGradient })
// the panel as it stood in the hidden app (1280 x 795 window, sidebar 240): 434 x 753 at (840, 36)
const PLACE: Place = { Ww: 1280, Wh: 795, x0: 840, y0: 36, W: 434, H: 753 }
const fieldFor = (line: string, dark: boolean): FieldAt => { const L = parseLight(line)!, stops = diagStops(L.field!, dark); return (x, y) => { const c = diagColourAt(stops, diagPlace(x, y, PLACE.Ww, PLACE.Wh)); return [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255) as [number, number, number] } }

describe('one rounding, dithered', () => {
  it('encodes near black to a hundredth of a code', () => {
    for (const l of [0, 0.0005, 0.002, 0.01, 0.05, 0.2, 0.7, 1]) expect(Math.abs(encodeFast(l) - encode(l))).toBeLessThan(0.02)
  })
  it('has blue noise with every value once in 16', () => {
    const n = blueNoise(); expect(n.length).toBe(64 * 64); expect(new Set(n).size).toBe(256)
  })
  it('keeps a dark, shallow gradient smooth: no flat blocks, its mean kept (dither is noise, not a bias)', () => {
    const W = 434, H = 754, f = fieldOf(54, 94, (x, y) => { const l = 0.004 + 0.003 * x + 0.002 * y; return [l, l * 1.1, l * 1.4] })
    const px = present(f, W, H)
    expect(flatBlocks(px, W, H)).toBeLessThan(0.02)
    for (const [x, y] of [[40, 40], [200, 380], [400, 700]] as const) {
      let s = 0; for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) s += px[((y + j) * W + x + i) * 4 + 2]!
      expect(Math.abs(s / 256 - encode((0.004 + 0.003 * ((x + 8) / W) + 0.002 * ((y + 8) / H)) * 1.4))).toBeLessThan(0.35)
    }
  })
})

describe('the line the browser sends', () => {
  it('carries the frame: the lamps, the bake, the field, the top bar', () => {
    const L = parseLight(DARK)!
    expect(L.lamps).toHaveLength(4); expect(L.lamps[2]!.strength).toBeCloseTo(0.28); expect(L.foot).toBeCloseTo(0.52)
    expect(L.bakeLight).toBe(false); expect(L.field).toEqual(QO.settings.frameGradient.map(c => c.toLowerCase())); expect(L.toolbar).toBe(36); expect(L.lightOn).toBe(true)
    expect(parseLight(LIGHT)!.bakeLight).toBe(true)
  })
  it('carries the theme\'s dials and parts, the sidebar\'s side, and the top bar at the Interface size', () => {
    const L = parseLight(frameLightLine(QO, true, { ...OPTS, light: 120, grain: 40, lightPart: false, sidebarRight: true, interfaceScale: 125 }))!
    expect(L.lightK).toBeCloseTo(1.2); expect(L.grainK).toBeCloseTo(0.4); expect(L.lightOn).toBe(false); expect(L.right).toBe(true); expect(L.toolbar).toBeCloseTo(45)
    expect(parseLight(frameLightLine(QO, true, { ...OPTS, material: 'glass' }))!.field).toBeNull()
  })
  it('reads it strictly', () => {
    for (const bad of ['', 'x1', 'l2,475066,0.04', 'l0.2,47506,0.1', 'l0.2,475066,0.1;q1', 'l0.2,ZZ5066,0.1', 't36', 'l0.2,475066,0.1;b2', 'l0.2,475066,0.1;f', 'l0.2,475066,0.1;k3,1']) expect(parseLight(bad)).toBeNull()
  })
})

describe('the light IS the browser\'s', () => {
  // bake.ts frame(): 220 x 320, u from 0 to 2.2 sidebar widths, v down the window; laid (straight alpha) over the frame's colour
  for (const [look, pack, line, light] of [['Dark', QO, DARK, false], ['Light', QO_DAY, LIGHT, true]] as const) {
    it(`matches the baked frame picture laid over the same colour, every pixel of it, in ${look}`, () => {
      const pic = bake(pack as never, undefined, {}, light)['--tpl-img-frame']!, L = parseLight(line)!, base: [number, number, number] = light ? [0.84, 0.89, 0.83] : [0.14, 0.15, 0.18]
      let worst = 0
      for (let j = 0; j < pic.h; j += 3) for (let i = 0; i < pic.w; i += 3) {
        const u = ((i + 0.5) / pic.w) * 2.2, v = (j + 0.5) / pic.h, k = (j * pic.w + i) * 4, a = pic.px[k + 3]!
        const want = [0, 1, 2].map(c => pic.px[k + c]! * a + base[c]! * (1 - a)), got = lightOver(base, L, u, v)
        for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(got[c]! - want[c]!) * 255)
      }
      expect(worst).toBeLessThan(1.5) // within the rounding of the line's colours
    })
  }
  it('has the grain\'s mask of the browser (bake.ts grainMask), in Dark and from the day values in Light', () => {
    expect(GRAIN_LIT).toBe(B_LIT); expect(GRAIN_FULL_AT).toBe(B_FULL)
    for (const [pack, line] of [[QO, DARK], [QO_DAY, LIGHT]] as const) {
      const m = grainMask(pack as never), L = parseLight(line)!
      for (let j = 0; j < m.h; j += 4) for (let i = 0; i < m.w; i += 2) {
        const want = m.px[(j * m.w + i) * 4 + 3]!, s = (x: number) => { const t = Math.min(1, Math.max(0, x / GRAIN_FULL_AT)); return t * t * (3 - 2 * t) }
        expect(Math.abs(1 - (1 - GRAIN_LIT) * s(sideLight(L, (i + 0.5) / m.w, (j + 0.5) / m.h)) - want)).toBeLessThan(0.002)
      }
    }
  })
})

describe('the panel\'s ground round itself', () => {
  it('is the frame\'s diagonal field where the light does not reach (the window\'s own colour at that place)', () => {
    const fieldAt = fieldFor(DARK, true), { field } = frameGround({ ...parseLight(DARK)!, lightOn: false }, fieldAt, PLACE, 54, 94, true)
    for (const [i, j] of [[0, 0], [53, 93], [27, 47]] as const) {
      const xWin = PLACE.x0 + ((i + 0.5) / 54) * PLACE.W, yWin = PLACE.y0 + ((j + 0.5) / 94) * PLACE.H, want = fieldAt(xWin, yWin), o = (j * 54 + i) * 3
      for (let c = 0; c < 3; c++) expect(Math.abs(encode(field.rgb[o + c]!) / 255 - want[c]!)).toBeLessThan(0.002)
    }
  })
  it('is exactly the frame, lit at its inner edge (by the page) and shadowed at its outer edge (the window\'s), as the sidebar is mirrored; the grain\'s stretch', () => {
    const w = 54, h = 94, L = parseLight(DARK)!, f = fieldFor(DARK, true), { field, grain } = frameGround(L, f, PLACE, w, h, true)
    const Y = (x: number, y: number) => { const o = (y * w + x) * 3; return luminance(field.rgb[o]!, field.rgb[o + 1]!, field.rgb[o + 2]!) }
    const row = Math.round(((0.7 * PLACE.Wh - PLACE.y0) / PLACE.H) * h) // the 0.70 lamp's height
    expect(Y(0, row)).toBeGreaterThan(Y(w - 1, row) * 1.5)
    // nothing held: each pixel is the light laid over the field, as the layer lays it
    for (const [i, j] of [[0, row], [w - 1, row], [27, 20], [10, h - 1]] as const) {
      const x = PLACE.x0 + ((i + 0.5) / w) * PLACE.W, y = PLACE.y0 + ((j + 0.5) / h) * PLACE.H, want = lightOver(f(x, y), L, (PLACE.Ww - x) / (PLACE.Ww - PLACE.x0), y / PLACE.Wh, Math.min(1, Math.max(0, (y - 36) / (1.4 * 36)))), o = (j * w + i) * 3
      for (let c = 0; c < 3; c++) expect(Math.abs(encode(field.rgb[o + c]!) / 255 - want[c]!)).toBeLessThan(0.002)
    }
    expect(grain[row * w + w - 4]!).toBeGreaterThan(0.5) // the grain by the window's edge
    expect(grain[row * w]).toBe(0) // gone before the inner edge, as on the sidebar
  })
  it('keeps the light out from under the top bar (the layer\'s mask), and the Light dial dims it', () => {
    const L = parseLight(DARK)!, top = { ...PLACE, y0: 0 }, f = fieldFor(DARK, true)
    const lit = frameGround(L, f, top, 54, 94, true).field, plain = frameGround({ ...L, lightOn: false }, f, top, 54, 94, true).field, dim = frameGround({ ...L, lightK: 0.5 }, f, PLACE, 54, 94, true).field, full = frameGround(L, f, PLACE, 54, 94, true).field
    for (let c = 0; c < 3; c++) expect(lit.rgb[c]).toBeCloseTo(plain.rgb[c]!, 6) // the first row lies under the top bar
    const at = (F: Field) => luminance(F.rgb[60 * 54 * 3]!, F.rgb[60 * 54 * 3 + 1]!, F.rgb[60 * 54 * 3 + 2]!)
    expect(at(dim)).toBeLessThan(at(full))
  })
  it('keeps the words readable on the full light: 4.5:1 and more in Dark (7:1 for this theme), 10:1 and more in Light', () => {
    for (const [line, dark, ink, bar] of [[DARK, true, '#ededef', 7], [LIGHT, false, 'rgb(0 0 0 / .88)', 10]] as const) {
      const { field } = frameGround(parseLight(line)!, fieldFor(line, dark), PLACE, 54, 94, dark), m = mutedOf(ink)!
      for (let i = 0; i < 54 * 94; i++) expect(mutedContrast([field.rgb[i * 3]!, field.rgb[i * 3 + 1]!, field.rgb[i * 3 + 2]!], m)).toBeGreaterThanOrEqual(bar)
    }
  })
  it('lands on the screen with no flat 4 x 4 blocks, the frame\'s grain tile laid by its strength', () => {
    const W = 868, H = 1506, { field, grain } = frameGround(parseLight(DARK)!, fieldFor(DARK, true), PLACE, 109, 189, true)
    const tile = { data: new Uint8ClampedArray(128 * 128 * 4).map((_, i) => (i % 4 === 3 ? ((i * 7919) % 13 === 0 ? 255 : 0) : (i * 31) % 2 ? 255 : 0)), size: 128, step: 1, ox: 1680, oy: 72 }
    expect(flatBlocks(present(field, W, H, grain, undefined, tile), W, H)).toBeLessThan(0.02)
  })
})

describe('the quieter inks on the frame\'s light (the proof found "Copy" at 4.1:1 where the lamp is strongest)', () => {
  it('reads the panel\'s tokens as they are written', () => {
    expect(mutedOf('rgb(237 237 239 / .58)')).toEqual({ rgb: [237, 237, 239], alpha: 0.58 })
    expect(mutedOf('rgba(0, 0, 0, 0.58)')).toEqual({ rgb: [0, 0, 0], alpha: 0.58 })
    expect(mutedOf('#ededef')).toEqual({ rgb: [237, 237, 239], alpha: 1 })
    for (const bad of ['', 'red', 'rgb(300 0 0)', 'var(--x)']) expect(mutedOf(bad)).toBeNull()
  })
  it('raises an ink just enough for 4.5:1 on every pixel (Dark, where the light is strong), and leaves it as it is where it reads (Light)', () => {
    for (const [line, dark, ink] of [[DARK, true, 'rgb(237 237 239 / .58)'], [LIGHT, false, 'rgb(0 0 0 / .58)']] as const) {
      const m = mutedOf(ink)!, { field } = frameGround(parseLight(line)!, fieldFor(line, dark), PLACE, 54, 94, dark), a = inkFor(field, m)
      if (dark) expect(a).toBeGreaterThan(m.alpha); else expect(a).toBe(m.alpha)
      expect(a).toBeLessThanOrEqual(0.9)
      for (let i = 0; i < 54 * 94; i++) expect(mutedContrast([field.rgb[i * 3]!, field.rgb[i * 3 + 1]!, field.rgb[i * 3 + 2]!], { ...m, alpha: a })).toBeGreaterThanOrEqual(MUTED_BAR)
    }
  })
})

describe('the picture the page paints (no canvas)', () => {
  it('is an uncompressed top-down BMP whose pixels are the RGBA bytes as they are', async () => {
    const W = 3, H = 2, px = new Uint8ClampedArray(W * H * 4).map((_, i) => (i * 37) & 255), b = bmpOf(px, W, H), u = new Uint8Array(await b.arrayBuffer()), d = new DataView(u.buffer)
    expect(b.type).toBe('image/bmp'); expect(String.fromCharCode(u[0]!, u[1]!)).toBe('BM')
    expect(d.getUint32(2, true)).toBe(u.length); expect(d.getUint32(10, true)).toBe(122); expect(d.getInt32(18, true)).toBe(W); expect(d.getInt32(22, true)).toBe(-H)
    expect([54, 58, 62, 66].map(o => d.getUint32(o, true))).toEqual([0xff, 0xff00, 0xff0000, 0xff000000])
    expect([...u.slice(122)]).toEqual([...px])
  })
})

describe('the cost', () => {
  it('makes the widest Retina pane (700 x 800 CSS, 1400 x 1600 device) in well under a few frames', () => {
    const place = { Ww: 1600, Wh: 846, x0: 894, y0: 40, W: 700, H: 800 }, t0 = performance.now(), { field, grain } = frameGround(parseLight(DARK)!, fieldFor(DARK, true), place, 175, 200, true)
    present(field, 1400, 1600, grain)
    expect(performance.now() - t0).toBeLessThan(500)
  })
})

// 14.10 (an earlier pass): the covering pieces take the ground's own colour under them, never the panel's flat surface
describe('the ground under a covering piece', () => {
  // a 16 x 8 device-pixel ground: a left half of one colour, a right half of another, with a ±1 dither
  const W = 16, H = 8, px = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 4, d = (x + y) % 2 ? 1 : -1; px.set(x < 8 ? [81 + d, 26 + d, 39 + d, 255] : [56 + d, 15 + d, 31 + d, 255], o) }
  const g = cellsOf(px, W, H, 4)
  it('averages the dither away, cell by cell', () => {
    expect([g.gw, g.gh]).toEqual([4, 2])
    expect([...g.rgb.slice(0, 3)]).toEqual([81, 26, 39])
    expect([...g.rgb.slice(9, 12)]).toEqual([56, 15, 31])
  })
  it('gives a piece the ground under it, where it lies', () => {
    expect(groundUnder(g, 0, 0, 6, 6)).toEqual([81, 26, 39])
    expect(groundUnder(g, 9, 2, 6, 6)).toEqual([56, 15, 31])
  })
  it('clamps a piece that reaches past the ground, and gives nothing for one wholly outside', () => {
    expect(groundUnder(g, -10, -10, 14, 14)).toEqual([81, 26, 39])
    expect(groundUnder(g, 40, 40, 4, 4)).toBeNull()
  })
})
