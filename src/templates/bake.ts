/**
 * The template's light, drawn ONCE into small see-through pictures from the pack's checked values and nothing else: a port of the art lead's baker
 * (the design notes), same formulas, same order of pictures. Pure: numbers in, straight-alpha RGBA floats out (templates/png.ts makes
 * them pictures). Why pictures and not stacked CSS gradients: the engine dithers every gradient with the same two-pixel pattern, and seven on one
 * surface add up to a weave (bake.py's own note). The pictures are stretched to their surface, so every shape is in shares of it: u from the left,
 * v from the top. Bake again only when the pixel ratio or a row's or tile's height or corner changes; never for a width and never in a motion.
 *
 * Random numbers: the material's texture and mottle come from numpy's generator in the Python baker. The app ships them (`Shipped`: the texture tiles and the
 * mottle field, made by qa/templates/add-pack.py) so every pack matches the Python baker within one level, picture for picture (tests/template-bake.test.ts).
 * The seeded generator below draws them only when nothing is shipped (a pack being tried before it is added).
 */
export type Rgb = [number, number, number];
export interface Picture { w: number; h: number; /** straight-alpha RGBA, 0..1, row after row */ px: Float64Array }
export interface Sizes { dpr: number; row: [number, number, number]; tile: [number, number, number]; carried?: [number, number, number] }
export const DEFAULT_SIZES: Sizes = { dpr: 2, row: [432, 64, 16], tile: [136, 80, 16], carried: [432, 64, 16] };
/** The values the baker reads (a checked pack: templates/values.ts). */
export interface BakeValues {
  light: Record<'sun' | 'gold' | 'rose' | 'sky' | 'deep' | 'bodyA' | 'bodyB', string>;
  side: { light: { at: number; colour: string; strength: number }[]; sky: number; shadow: number; foot: number };
  rows: { tint: number; top: number; shade: number; bloom: number; bloomRose: number; rimAngle: number; hoverBloom: number; lampAt?: number[] };
  tiles: { bloom: number; hover: number; rimAngle: number; lampAt?: number[] };
  material?: Partial<Material>;
  /** Optional tuning of the Light derivation (bake's `light`): body, line, tint, shade. */
  lightAppearance?: { body?: number; line?: number; tint?: number; shade?: number };
}
export interface Material { rim: number; rimProfile: number; depth: number; dome: number; edgeLine: number; edgeShade: number; highlight: number; coat: number; coatAt: number; coatWidth: number; texture: string; textureScale: number; textureDepth: number; mottle: number }
export const TEXTURES = ['none', 'hammered', 'brushed', 'paper', 'frost', 'rain', 'stone'] as const;
const MAT0: Material = { rim: 1.5, rimProfile: 1, depth: 1, dome: 1, edgeLine: .75, edgeShade: .45, highlight: .46, coat: 0, coatAt: .30, coatWidth: .16, texture: 'none', textureScale: 1, textureDepth: .5, mottle: 0 };

export const hexRgb = (h: string): Rgb => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const clip = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);
export const smooth = (a: number, b: number, x: number) => { const t = clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const ellipse = (u: number, v: number, cx: number, cy: number, rx: number, ry: number) => Math.sqrt(((u - cx) / rx) ** 2 + ((v - cy) / ry) ** 2);
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] * (1 - t) + b[0] * t, a[1] * (1 - t) + b[1] * t, a[2] * (1 - t) + b[2] * t];
const scale = (a: Rgb, k: number, add = 0): Rgb => [a[0] * k + add, a[1] * k + add, a[2] * k + add];

/** Layers from the bottom up; each is a colour (fixed or per pixel) and a strength per pixel. One picture with straight alpha (bake.py over()). */
type Layer = { col: Rgb | ((i: number) => Rgb); al: (i: number) => number };
function over(layers: Layer[], w: number, h: number): Picture {
  const n = w * h, rgb = new Float64Array(n * 3), a = new Float64Array(n);
  for (const { col, al } of layers) {
    for (let i = 0; i < n; i++) {
      const k = clip(al(i), 0, 1), c = typeof col === 'function' ? col(i) : col;
      rgb[i * 3] = c[0] * k + rgb[i * 3] * (1 - k); rgb[i * 3 + 1] = c[1] * k + rgb[i * 3 + 1] * (1 - k); rgb[i * 3 + 2] = c[2] * k + rgb[i * 3 + 2] * (1 - k);
      a[i] = k + a[i] * (1 - k);
    }
  }
  const px = new Float64Array(n * 4);
  for (let i = 0; i < n; i++) { const d = Math.max(a[i], 1e-6); px[i * 4] = rgb[i * 3] / d; px[i * 4 + 1] = rgb[i * 3 + 1] / d; px[i * 4 + 2] = rgb[i * 3 + 2] / d; px[i * 4 + 3] = a[i]; }
  return { w, h, px };
}

/** A seeded generator (mulberry32) and its normal numbers: our own random numbers, the same on every machine. */
export function seeded(seed: number): { next: () => number; normal: () => number } {
  let s = seed >>> 0, spare: number | null = null;
  const next = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const normal = () => { if (spare !== null) { const v = spare; spare = null; return v; } let u = 0; while (u <= 1e-12) u = next(); const v = next(), r = Math.sqrt(-2 * Math.log(u)); spare = r * Math.sin(2 * Math.PI * v); return r * Math.cos(2 * Math.PI * v); };
  return { next, normal };
}
/** Noise that repeats every n pixels, made of waves between lo and hi cycles per tile (bake.py pnoise): a band-passed field by a discrete Fourier transform. */
export function pnoise(n: number, lo: number, hi: number, ax = 1, ay = 1, seed = 0): Float64Array {
  const g = seeded(100 + seed), re = new Float64Array(n * n), im = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) re[i] = g.normal();
  const cos = new Float64Array(n), sin = new Float64Array(n); for (let k = 0; k < n; k++) { cos[k] = Math.cos(2 * Math.PI * k / n); sin[k] = Math.sin(2 * Math.PI * k / n); }
  const pass = (inverse: boolean) => {   // rows then columns, in place
    const tr = new Float64Array(n), ti = new Float64Array(n), sg = inverse ? 1 : -1;
    for (const rows of [true, false]) for (let line = 0; line < n; line++) {
      const at = (k: number) => (rows ? line * n + k : k * n + line);
      for (let k = 0; k < n; k++) { let sr = 0, si = 0; for (let j = 0; j < n; j++) { const m = (k * j) % n, c = cos[m], s = sg * sin[m], xr = re[at(j)], xi = im[at(j)]; sr += xr * c - xi * s; si += xr * s + xi * c; } tr[k] = sr; ti[k] = si; }
      for (let k = 0; k < n; k++) { re[at(k)] = inverse ? tr[k] / n : tr[k]; im[at(k)] = inverse ? ti[k] / n : ti[k]; }
    }
  };
  pass(false);
  const f = (k: number) => (k < Math.ceil(n / 2) ? k : k - n), mid = Math.log(Math.sqrt(lo * hi)), wid = Math.log(hi / lo) / 2;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const r = Math.sqrt((f(x) * ax) ** 2 + (f(y) * ay) ** 2), b = r > 0 ? Math.exp(-(((Math.log(Math.max(r, 1e-6)) - mid) / wid) ** 2)) : 0; re[y * n + x] *= b; im[y * n + x] *= b; }
  pass(true);
  let lo2 = Infinity, hi2 = -Infinity; for (let i = 0; i < n * n; i++) { lo2 = Math.min(lo2, re[i]); hi2 = Math.max(hi2, re[i]); }
  const out = new Float64Array(n * n), span = Math.max(hi2 - lo2, 1e-9); for (let i = 0; i < n * n; i++) out[i] = (re[i] - lo2) / span;
  return out;
}

const FRAME_K = 2.2, FRAME_HEIGHTS = [.30, .26, .19, .20];
/** The side light's own strength at (u, v) of the frame (u in sidebar widths, v down the window): the four lamps of frame(), laid over each other, with no colour. */
const sideLight = (S: BakeValues['side'], u: number, v: number) => { let keep = 1; for (const k of [3, 0, 1, 2]) { const st = S.light[k], d = ellipse(u, v, 1.08, st.at, 1.28, FRAME_HEIGHTS[k]); keep *= 1 - clip(st.strength * Math.exp(-3.6 * d) * (1 - smooth(.55, .95, d)), 0, 1); } return 1 - keep; };
/** Where the frame light is at its strongest the grain keeps this much of itself; GRAIN_FULL_AT is the light's strength (as laid) that counts as fully lit. */
export const GRAIN_LIT = .4, GRAIN_FULL_AT = .45;
/**
 * The frame's grain follows its light (the themes audit, tell 2: one even tile over the whole surface reads as made): over the sidebar's own stretch of the frame (u 0..1),
 * a mask whose strength is 1 where the frame is unlit and falls to GRAIN_LIT where the side light is at its strongest. Drawn from the pack as it is (Dark's light: in Light
 * the grain is at half already), white with the strength as alpha; not part of `bake` (bake.py's fourteen pictures stay as they are).
 */
export function grainMask(V: BakeValues, w = 64, h = 160): Picture {
  const px = new Float64Array(w * h * 4);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const lit = smooth(0, GRAIN_FULL_AT, sideLight(V.side, (i + .5) / w, (j + .5) / h)), k = (j * w + i) * 4;
    px[k] = px[k + 1] = px[k + 2] = 1; px[k + 3] = 1 - (1 - GRAIN_LIT) * lit;
  }
  return { w, h, px };
}
/** What the app ships instead of drawing (numpy's random numbers: qa/templates/add-pack.py): the shared mottle field (256 x 256, 0..1), and whether the pack's
 *  texture tiles are shipped (then the texture is not drawn here; the engine writes the tile's address into its rule). */
export interface Shipped { mottle?: Float64Array | null; texture?: boolean }
/** The pack's values lit for a light surface (the art lead's LIGHT-TABS; bake.py `--light`, the same steps): the rows' tint at least .55, the material's edge shade x .6,
 *  the frame light at half its strength with its foot and shadow off. The colours are changed in `bake` (on the real numbers, as bake.py does). */
export function lightPack(V: BakeValues): BakeValues {
  const LT = V.lightAppearance ?? {}, M = V.material ?? {};
  return { ...V, rows: { ...V.rows, tint: Math.max(V.rows.tint, LT.tint ?? .55) }, material: { ...M, edgeShade: (M.edgeShade ?? MAT0.edgeShade) * (LT.shade ?? .6) },
    side: { ...V.side, light: V.side.light.map(l => ({ ...l, strength: l.strength * .5 })), foot: 0, shadow: 0 } };
}
/** `light`: the same material lit for Acira's Light appearance (the sidebar is light there): see lightPack. Dark is the pack as it is. */
export function bake(V0: BakeValues, sizes: Sizes = DEFAULT_SIZES, shipped: Shipped = {}, light = false): Record<string, Picture> {
  const V = light ? lightPack(V0) : V0;
  const DPR = sizes.dpr, MAT: Material = { ...MAT0, ...(V.material ?? {}) } as Material;
  if (!(TEXTURES as readonly string[]).includes(MAT.texture)) throw new Error('unknown texture: ' + MAT.texture);
  const L = Object.fromEntries(Object.entries(V.light).map(([k, v]) => [k, hexRgb(v)])) as Record<keyof BakeValues['light'], Rgb>, WHITE: Rgb = [1, 1, 1];
  if (light) {
    const LT = V.lightAppearance ?? {}, body = LT.body ?? .22;
    L.bodyA = mix(WHITE, L.bodyA, body); L.bodyB = mix(WHITE, L.bodyB, body);
    L.deep = mix(hexRgb(V.light.bodyA), L.deep, .35); L.sky = [1, 1, 1]; L.gold = mix(L.sun, L.rose, LT.line ?? .45);
  }

  function frame(): Picture {
    const w = 220, h = 320, S = V.side, heights = FRAME_HEIGHTS;
    const U = (i: number) => ((i % w) + .5) / w * FRAME_K, Vv = (i: number) => (Math.floor(i / w) + .5) / h;
    const outRight = (i: number) => 1 - smooth(1.75, FRAME_K - .02, U(i));
    const layers: Layer[] = [
      // the foot's shade keeps one strength to a little past the sidebar's inner edge (u = 1.06) and only then falls away: no slope across the foot's junction (the art lead, 7 Dec)
      { col: L.deep, al: i => { const t = 1 - Vv(i), u = U(i); return S.foot * Math.exp(-t / .085) * (1 - smooth(.20, .34, t)) * (1 - smooth(1.06, 1.6, u)); } },
      { col: L.deep, al: i => S.shadow * (1 - smooth(0, .40, U(i))) ** 1.4 },
      { col: L.sky, al: i => { const u = U(i); return S.sky * smooth(.54, 1.0, u) * (1 - smooth(1.0, 1.7, u)); } },
    ];
    for (const k of [3, 0, 1, 2]) { const st = S.light[k], c = hexRgb(st.colour); layers.push({ col: c, al: i => { const d = ellipse(U(i), Vv(i), 1.08, st.at, 1.28, heights[k]); return st.strength * Math.exp(-3.6 * d) * (1 - smooth(.55, .95, d)) * outRight(i); } }); }
    return over(layers, w, h);
  }
  const env = (rx: number, ry: number) => 0.32 + 0.22 * ry + 1.6 * Math.exp(-(((rx - 0.42) / 0.085) ** 2)) * smooth(-0.7, 0.1, ry) + 0.9 * Math.exp(-(((rx + 0.50) / 0.14) ** 2)) * smooth(-0.5, 0.4, ry)
    + 1.1 * Math.exp(-(((ry - 0.62) / 0.10) ** 2)) + 0.5 * Math.exp(-(((rx - 0.05) / 0.05) ** 2)) * smooth(0.0, 0.6, ry);
  let mottle: Float64Array | null = null;

  function relief(size: [number, number, number], angle: number, sun: [number, number], o: { bloomK?: number; roseK?: number; tint?: [number, number]; body?: boolean; shadeK?: number } = {}): Picture {
    const [w, h, rad] = size, R = V.rows, bloomK = o.bloomK ?? 1, roseK = o.roseK ?? 1, tint = o.tint ?? [1.06, .94], body = o.body ?? true, shadeK = o.shadeK ?? 1, n = w * h;
    const sd = new Float64Array(n), H = new Float64Array(n), bw = MAT.rim * DPR;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const x = i + .5, y = j + .5, qx = Math.abs(x - w / 2) - (w / 2 - rad), qy = Math.abs(y - h / 2) - (h / 2 - rad), k = j * w + i;
      const s = -(Math.sqrt(Math.max(qx, 0) ** 2 + Math.max(qy, 0) ** 2) + Math.min(Math.max(qx, qy), 0) - rad); sd[k] = s;
      const t = clip(s / bw, 0, 1); let hh = MAT.rimProfile * Math.sin(t * Math.PI / 2) + (1 - MAT.rimProfile) * t;
      hh += MAT.dome * (0.34 * (1 - ((y - h / 2) / (h / 2)) ** 2) * smooth(0, bw * 2.2, s) + 0.10 * (1 - ((x - w / 2) / (w / 2)) ** 2) * smooth(0, bw * 2.2, s)); H[k] = hh;
    }
    const hx = new Float64Array(n), hy = new Float64Array(n);
    for (let j = 0; j < h; j++) for (let i = 1; i < w - 1; i++) hx[j * w + i] = (H[j * w + i + 1] - H[j * w + i - 1]) / 2;
    for (let j = 1; j < h - 1; j++) for (let i = 0; i < w; i++) hy[j * w + i] = (H[(j + 1) * w + i] - H[(j - 1) * w + i]) / 2;
    const a = angle * Math.PI / 180, tx = Math.sin(a), ty = -Math.cos(a), lx = -tx, ly = -ty;
    let g0 = lx * .41, g1 = ly * .41, g2 = .91; { const m = Math.hypot(g0, g1, g2); g0 /= m; g1 /= m; g2 /= m; }
    const bump = 1.25 * (DPR / 2) * MAT.depth;
    const facing = new Float64Array(n), nX = new Float64Array(n), nY = new Float64Array(n), nZ = new Float64Array(n), ndl = new Float64Array(n);
    let glint = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      facing[k] = -(hx[k] * lx + hy[k] * ly) * (2 / DPR) * MAT.depth;
      let nx = -bump * hx[k], ny = -bump * hy[k], nz = 1; const nn = Math.sqrt(nx * nx + ny * ny + nz * nz); nx /= nn; ny /= nn; nz /= nn; nX[k] = nx; nY[k] = ny; nZ[k] = nz;
      ndl[k] = clip(nx * g0 + ny * g1 + nz * g2, 0, 1); glint[k] = smooth(0.955, 0.9985, 2 * ndl[k] * nz - g2);
    }
    for (let p = 0; p < 2; p++) {    // np.roll: the neighbours wrap round the picture's edges
      const next = new Float64Array(n);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const up = ((j - 1 + h) % h) * w + i, dn = ((j + 1) % h) * w + i, lf = j * w + (i - 1 + w) % w, rt = j * w + (i + 1) % w; next[j * w + i] = (glint[j * w + i] * 4 + glint[up] + glint[dn] + glint[lf] + glint[rt]) / 8; }
      glint = next;
    }
    const at = (k: number) => [((k % w) + .5) / w, (Math.floor(k / w) + .5) / h] as const;
    const edL = (k: number) => smooth(0.05, 0.17, facing[k]), edD = (k: number) => smooth(0.05, 0.17, -facing[k]);
    const key = (k: number) => glint[k] * smooth(0, bw * .5, sd[k]) * MAT.highlight + edL(k) * MAT.edgeLine;
    const near = (k: number) => { const [u, v] = at(k); return Math.exp(-ellipse(u, v, sun[0], sun[1], 1.0, 1.6) * 1.15); };
    const up = (k: number) => -nY[k], skyward = (k: number) => clip(up(k) / .42, 0, 1);
    const layers: Layer[] = [];
    if (body) {
      if (MAT.mottle > 0 && !mottle) mottle = shipped.mottle ?? pnoise(256, 1.2, 4.5, .45, 1, 4);
      layers.push({
        col: k => { const [u] = at(k), d = clip((0.80 + 0.28 * ndl[k]) / (0.80 + 0.28 * g2), 0, 1.3), c = mix(L.bodyA, L.bodyB, u); return [clip(c[0] * d, 0, 1), clip(c[1] * d, 0, 1), clip(c[2] * d, 0, 1)]; },
        al: k => { const [u] = at(k); let wash = 1; if (MAT.mottle > 0 && mottle) { const x = k % w, y = Math.floor(k / w); wash = 1 + MAT.mottle * 1.3 * (mottle[((y * 3) % 256) * 256 + (x % 256)] - .5); } return clip(R.tint * (tint[0] * (1 - u) + tint[1] * u) * wash, 0, 1); },
      });
    }
    layers.push({ col: L.deep, al: k => clip(R.shade * shadeK * 3.2 * clip(-up(k), 0, 1) * (1 - edL(k)) + MAT.edgeShade * edD(k) * (1 - .75 * skyward(k)), 0, .85) });
    const skyCol = scale(L.sky, .55, .45);
    layers.push({ col: skyCol, al: k => { const nz = nZ[k], e = env(2 * nz * nX[k], -2 * nz * nY[k]), fr = 0.04 + 0.96 * (1 - nz) ** 5; return clip(R.top * 3.4 * clip(up(k), 0, 1) + 0.34 * skyward(k) * (1 - smooth(bw * .9, bw * 1.5, sd[k])) + fr * 0.25 * e * .55, 0, .8); } });
    const dist = (k: number) => { const [u, v] = at(k); return w > 3 * h ? ellipse(u, v, sun[0], sun[1], .62, 1.60) : ellipse(u, v, sun[0], sun[1], 1.10, 1.30); };
    layers.push({ col: k => mix(L.sun, L.rose, smooth(.05, .50, dist(k))), al: k => { const d = dist(k); return (R.bloom * bloomK * Math.exp(-((d / .30) ** 2)) + R.bloomRose * roseK * .70 * (1 - smooth(.20, .78, d))) * smooth(0, bw * 1.5, sd[k]); } });
    if (MAT.coat > 0) {
      const face = (k: number) => smooth(0, bw * 1.6, sd[k]);
      const win = (k: number) => { const [u, v] = at(k), vv = v + (u - .5) * .05 * (tx >= 0 ? 1 : -1); return Math.exp(-(((vv - MAT.coatAt) / MAT.coatWidth) ** 2)) * (.38 + .62 * near(k) ** .8); };
      layers.push({ col: L.deep, al: k => MAT.coat * .30 * smooth(MAT.coatAt, 1.0, at(k)[1]) * face(k) });
      layers.push({ col: scale(L.sky, .28, .72), al: k => { const nz = nZ[k], e = env(2 * nz * nX[k], -2 * nz * nY[k]), fr = 0.04 + 0.96 * (1 - nz) ** 5; return clip(MAT.coat * (.34 * win(k) + .16 * fr * e * .5) * face(k), 0, .6); } });
      layers.push({ col: scale(L.sky, .4, .6), al: k => MAT.coat * .22 * smooth(bw * 1.0, bw * 1.25, sd[k]) * (1 - smooth(bw * 1.25, bw * 1.9, sd[k])) * (.35 + .65 * clip(up(k) + .5, 0, 1)) });
    }
    layers.push({ col: k => mix(L.sun, L.gold, clip((key(k) - .70) * 1.6, 0, .65)), al: k => clip(key(k) * (0.10 + 0.90 * near(k) ** 1.6), 0, .84) });
    const pic = over(layers, w, h);
    for (let k = 0; k < n; k++) pic.px[k * 4 + 3] *= clip(sd[k] + .5, 0, 1);
    return pic;
  }

  function texture(angle: number): Picture {
    const kind = MAT.texture, sc = MAT.textureScale, dp = MAT.textureDepth, n = Math.round(96 * DPR);
    if (kind === 'none' || dp <= 0) return { w: 2, h: 2, px: new Float64Array(16) };
    const caps = (count: number, r0: number, r1: number, sharp: number, seed: number) => {
      const g = seeded(200 + seed), Hc = new Float64Array(n * n);
      for (let c = 0; c < count; c++) {
        const cx = g.next() * n, cy = g.next() * n, r = (r0 + (r1 - r0) * g.next()) * DPR / 2 * sc;
        for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const dx = Math.min(Math.abs(x - cx), n - Math.abs(x - cx)), dy = Math.min(Math.abs(y - cy), n - Math.abs(y - cy)); Hc[y * n + x] = Math.max(Hc[y * n + x], clip(1 - (dx * dx + dy * dy) / (r * r), 0, 1) ** sharp); }
      }
      return Hc;
    };
    const add = (...parts: [Float64Array, number][]) => { const o = new Float64Array(n * n); for (const [p, k] of parts) for (let i = 0; i < n * n; i++) o[i] += p[i] * k; return o; };
    let Ht: Float64Array, k: number, spark = new Float64Array(n * n), lens = false;
    if (kind === 'hammered') {
      Ht = caps(Math.trunc(300 / sc ** 2), 4.2, 7.2, 1, 1).map(v => 1 - v);
      for (let p = 0; p < 2; p++) { const o = new Float64Array(n * n); for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) o[y * n + x] = (Ht[y * n + x] * 4 + Ht[((y + n - 1) % n) * n + x] + Ht[((y + 1) % n) * n + x] + Ht[y * n + (x + n - 1) % n] + Ht[y * n + (x + 1) % n]) / 8; Ht = o; }
      Ht = add([Ht, 1], [pnoise(n, 20, 60, 1, 1, 1), .04]); k = 2.6;
    } else if (kind === 'brushed') { Ht = add([pnoise(n, 30 / sc, 90 / sc, .035, 1, 2), .7], [pnoise(n, 6, 20, .05, 1, 3), .3]); k = 5.0; }
    else if (kind === 'paper') { Ht = add([pnoise(n, 14 / sc, 70 / sc, 1, 1, 4), .6], [pnoise(n, 3, 9, 1, 1, 5), .25], [pnoise(n, 20 / sc, 60 / sc, .18, 1, 6), .30]); k = 2.6; }
    else if (kind === 'frost') {
      const a = pnoise(n, 5 / sc, 16 / sc, 1, 1, 7), b = pnoise(n, 12 / sc, 40 / sc, 1, 1, 8), s9 = pnoise(n, 40, 96, 1, 1, 9);
      Ht = new Float64Array(n * n); for (let i = 0; i < n * n; i++) Ht[i] = (1 - Math.abs(2 * a[i] - 1)) ** 2.2 * .8 + (1 - Math.abs(2 * b[i] - 1)) ** 3 * .35; k = 3.2;
      for (let i = 0; i < n * n; i++) spark[i] = (s9[i] > .88 ? 1 : 0) * smooth(.55, .9, Ht[i]) * .7;
    } else if (kind === 'rain') { const big = caps(Math.trunc(22 / sc ** 2), 2.6, 5.2, 1, 10), small = caps(Math.trunc(120 / sc ** 2), .8, 1.7, 1, 11); Ht = big.map((v, i) => Math.max(v, small[i] * .7)); k = 3.4; lens = true; }
    else { const p = pnoise(n, 3 / sc, 40 / sc, 1, 1, 13), q = pnoise(n, 20 / sc, 70 / sc, 1, 1, 14); Ht = p.map((v, i) => v * .7 + (q[i] > .7 ? -.12 : 0)); k = 3.0; }
    const a = angle * Math.PI / 180, lx = -Math.sin(a), ly = Math.cos(a), f = new Float64Array(n * n);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const hx = (Ht[y * n + (x + 1) % n] - Ht[y * n + (x + n - 1) % n]) / 2, hy = (Ht[((y + 1) % n) * n + x] - Ht[((y + n - 1) % n) * n + x]) / 2; f[y * n + x] = clip(-(hx * lx + hy * ly) * k * (2 / DPR) * 2.4, -1, 1); }
    const lit = (i: number) => smooth(0, 1, f[i]), shade = (i: number) => smooth(0, 1, -f[i]);
    if (lens) {
      const inside = (i: number) => smooth(0, .10, Ht[i]), sp = (i: number) => smooth(.45, .85, f[i]) * smooth(.10, .45, Ht[i]) * (1 - smooth(.45, .80, Ht[i]));
      return over([{ col: L.deep, al: i => dp * (.30 * lit(i) * inside(i) + .05 * inside(i)) }, { col: mix(L.sun, L.gold, .65), al: i => dp * (.36 * shade(i) * inside(i) + .62 * sp(i)) }], n, n);
    }
    return over([{ col: L.deep, al: i => dp * .34 * shade(i) }, { col: mix(L.sun, L.gold, .55), al: i => dp * .22 * lit(i) + dp * .45 * spark[i] * (f[i] > -.02 ? 1 : 0) }], n, n);
  }

  function hover(w: number, h: number, k: number, lamp: [number, number], rx: number, ry: number, edge: number, white: number, whiteFall: number, core: number, wide: number, wideLo: number, wideHi: number): Picture {
    const U = (i: number) => ((i % w) + .5) / w, Vv = (i: number) => (Math.floor(i / w) + .5) / h, d = (i: number) => ellipse(U(i), Vv(i), lamp[0], lamp[1], rx, ry);
    return over([{ col: WHITE, al: i => white * Math.exp(-Vv(i) / whiteFall) }, { col: i => mix(L.sun, L.rose, smooth(.05, edge, d(i))), al: i => k * Math.exp(-((d(i) / core) ** 2)) + k * wide * (1 - smooth(wideLo, wideHi, d(i))) }], w, h);
  }
  const lamp = (p: number[] | undefined, d: [number, number]): [number, number] => { const q = p ?? d; return [clip(Number(q[0]), 0, 1), clip(Number(q[1]), 0, 1)]; };
  const RL = lamp(V.rows.lampAt, [1, .64]), TL = lamp(V.tiles.lampAt, [1, 1]), TB = V.tiles.bloom / Math.max(V.rows.bloom, 1e-6);
  const rowLamp = (V.rows.lampAt ?? [1, .64]) as [number, number], tileLamp = (V.tiles.lampAt ?? [1, 1]) as [number, number];
  const CAP_L = Math.round(20 * DPR), CAP_R = Math.round(100 * DPR), NOMINAL: [number, number, number] = [Math.round(224 * DPR), sizes.row[1], sizes.row[2]];
  const three = (p: Picture): [Picture, Picture, Picture] => {
    const cut = (x0: number, x1: number): Picture => { const w = x1 - x0, px = new Float64Array(w * p.h * 4); for (let y = 0; y < p.h; y++) px.set(p.px.subarray((y * p.w + x0) * 4, (y * p.w + x1) * 4), y * w * 4); return { w, h: p.h, px }; };
    return [cut(0, CAP_L), cut(CAP_L, p.w - CAP_R), cut(p.w - CAP_R, p.w)];
  };
  const out: Record<string, Picture> = {
    '--tpl-img-frame': frame(),
    '--tpl-img-row-hover': hover(320, 64, V.rows.hoverBloom, rowLamp, .70, 1.70, .50, .035, .24, .30, .32, .20, .78),
    '--tpl-img-tile-hover': hover(136, 80, V.tiles.hover, tileLamp, 1.10, 1.30, .52, .05, .22, .34, .30, .22, .80),
    '--tpl-img-tile-open': relief(sizes.tile, V.tiles.rimAngle, TL, { bloomK: TB, roseK: TB * .6, tint: [0, 0], shadeK: .7 }),
  };
  for (const [name, pic] of [['plate', relief(NOMINAL, V.rows.rimAngle, RL)], ['plate-light', relief(NOMINAL, V.rows.rimAngle, RL, { body: false })], ['carried', relief(NOMINAL, V.rows.rimAngle, RL, { bloomK: .74, roseK: .66, tint: [.94, .82] })]] as const) {
    const [l, m, r] = three(pic); out[`--tpl-img-${name}-l`] = l; out[`--tpl-img-${name}-m`] = m; out[`--tpl-img-${name}-r`] = r;
  }
  out['--tpl-img-texture'] = shipped.texture ? { w: 2, h: 2, px: new Float64Array(16) } : texture(V.rows.rimAngle);
  return out;
}

/** A picture as 8-bit RGBA with the baker's own dither on the strength (random, one step, no pattern; only where there is any strength). `rand` null gives the plain rounding.
 *  `stillRows`: the last rows take no dither (the frame light: stretched to the window, at the sidebar's foot two neighbouring values one step apart read as a step; bake.py still_rows). */
export function toBytes(p: Picture, rand: (() => number) | null, stillRows = 0): Uint8Array {
  const n = p.w * p.h, out = new Uint8Array(n * 4), still = (p.h - stillRows) * p.w;
  for (let i = 0; i < n; i++) for (let c = 0; c < 4; c++) {
    let q = p.px[i * 4 + c] * 255; if (c === 3 && rand) { const d = rand() - rand(); if (p.px[i * 4 + 3] > 1e-4 && i < still) q += d; }   // the numbers are drawn for every pixel; the last `stillRows` rows take none
    out[i * 4 + c] = clip(Math.round(q), 0, 255);
  }
  return out;
}
