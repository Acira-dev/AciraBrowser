// SPDX-License-Identifier: AGPL-3.0-only
// The colour of the ground behind Settings (the co-founder's recipe, 22 Dec 2026, decided in the design notes item 13): the profile's painting keeps its shapes but gets ONE hue at an
// even lightness (strongest hue, olive skipped, a chroma floor), so it never passes through grey and the words on it always read. Pure: numbers in, numbers out.

const lin = (v: number) => { const s = v / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4; };
const gam = (v: number) => { const c = Math.max(0, Math.min(1, v)); return 255 * (c <= .0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - .055); };
export type Lab = [number, number, number];
export function toOklab(R: number, G: number, B: number): Lab {
  const r = lin(R), g = lin(G), b = lin(B);
  const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b), m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b), s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
  return [.2104542553 * l + .793617785 * m - .0040720468 * s, 1.9779984951 * l - 2.428592205 * m + .4505937099 * s, .0259040371 * l + .7827717662 * m - .808675766 * s];
}
export function fromOklab(L: number, a: number, b: number): [number, number, number] {
  const l = (L + .3963377774 * a + .2158037573 * b) ** 3, m = (L - .1055613458 * a - .0638541728 * b) ** 3, s = (L - .0894841775 * a - 1.291485548 * b) ** 3;
  return [gam(4.0767416621 * l - 3.3077115913 * m + .2309699292 * s), gam(-1.2684380046 * l + 2.6097574011 * m - .3413193965 * s), gam(-.0041960863 * l - .7034186147 * m + 1.707614701 * s)];
}
const degrees = (a: number, b: number) => (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;

/** The hue of a `#rrggbb` colour; `fallback` when it is grey or cannot be read. */
export function hueOfColour(colour: string | undefined, fallback = 262): number {
  const hex = /^#([0-9a-f]{6})$/i.exec(colour ?? '')?.[1];
  if (!hex) return fallback;
  const [, a, b] = toOklab(parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4), 16));
  return Math.hypot(a, b) < .02 ? fallback : degrees(a, b);
}

/** The strongest colour of the picture outside 50 to 150 degrees (olive and mud when dark); undefined when it has too little of one. */
export function pictureHue(px: ArrayLike<number>): number | undefined {
  const bins = new Float64Array(36), count = Math.floor(px.length / 4);
  const labs: Lab[] = [];
  for (let i = 0; i < count; i++) {
    const lab = toOklab(px[i * 4]!, px[i * 4 + 1]!, px[i * 4 + 2]!), C = Math.hypot(lab[1], lab[2]), h = degrees(lab[1], lab[2]);
    labs.push(lab);
    if (C > .02 && (h < 50 || h > 150)) bins[Math.floor(h / 10) % 36]! += C;
  }
  let best = 0, at = 0;
  for (let i = 0; i < 36; i++) { const v = bins[(i + 35) % 36]! + bins[i]! + bins[(i + 1) % 36]!; if (v > best) { best = v; at = i; } }
  if (!count || best / count < .004) return undefined;
  let a = 0, b = 0;
  for (const lab of labs) if (Math.abs((degrees(lab[1], lab[2]) - (at * 10 + 5) + 540) % 360 - 180) <= 20) { a += lab[1]; b += lab[2]; }
  return degrees(a, b);
}

export const GROUND = { dark: { L: .27, k: .12, hold: .03, C: .042 }, light: { L: .925, k: .08, hold: .02, C: .022 } } as const;
/** How far a pixel's hue may stand from the chosen one. */
export const HUE_HOLD = 12;

/** Rewrites every pixel of the (already blurred) picture in place to the chosen hue at the theme's own lightness and colour strength. */
export function paintGround(px: Uint8ClampedArray, dark: boolean, hue: number): void {
  const o = dark ? GROUND.dark : GROUND.light, count = Math.floor(px.length / 4), labs: Lab[] = [];
  let mean = 0;
  for (let i = 0; i < count; i++) { const lab = toOklab(px[i * 4]!, px[i * 4 + 1]!, px[i * 4 + 2]!); labs.push(lab); mean += lab[0] / count; }
  for (let i = 0; i < count; i++) {
    const [l, a, b] = labs[i]!, strength = Math.min(1, Math.hypot(a, b) / .05);
    const off = Math.max(-HUE_HOLD, Math.min(HUE_HOLD, (degrees(a, b) - hue + 540) % 360 - 180)) * strength;
    const L = o.L + Math.max(-o.hold, Math.min(o.hold, (l - mean) * o.k)), h = (hue + off) * Math.PI / 180;
    const [r, g, blue] = fromOklab(L, o.C * Math.cos(h), o.C * Math.sin(h));
    px[i * 4] = Math.round(r); px[i * 4 + 1] = Math.round(g); px[i * 4 + 2] = Math.round(blue); px[i * 4 + 3] = 255;
  }
}

/* ── The soft ground (the founder, try 33, the design notes "Update, 23 Dec ~15:20"): what the person has, big and blurred, an ambient field with its own changes of colour, as in the
 * account-redesign drawing (blur ~70 px, saturate 1.25, a tint over it). the co-founder's single even hue above stays for the first paint. The words: every pixel of the field is held
 * to a luminance at which the page's words read at 4.5:1 and its quiet words at 3:1, on the ground and on the cards over it (a 5 % white step): the tint is stronger exactly
 * where the picture is bright (or dark, in Light). */
export const SOFT = {
  /** Dark: at most this luminance (quiet words #bcbfc7 stay 3:1 on a card over it); Light: at least this (quiet words #50535c stay 3:1 on it). */
  dark: { maxY: .085, chroma: 1 },
  light: { minY: .55, chroma: .9 },
} as const;
const yOf = (r: number, g: number, b: number) => .2126 * r + .7152 * g + .0722 * b;
/** Rewrites the (already blurred) field in place: each pixel's lightness held where the words read (Oklab, so it keeps its colour: a picture's own changes of colour stay),
 *  then, as a last step for colours the screen cannot show at that lightness, its luminance clamped exactly. */
export function softenForWords(px: Uint8ClampedArray, dark: boolean): void {
  const count = Math.floor(px.length / 4), o = dark ? SOFT.dark : SOFT.light;
  // Oklab L of a grey at the limit (Y = L^3 for greys)
  const edge = Math.cbrt(dark ? SOFT.dark.maxY : SOFT.light.minY);
  for (let i = 0; i < count; i++) {
    let [L, a, b] = toOklab(px[i * 4]!, px[i * 4 + 1]!, px[i * 4 + 2]!);
    // the picture's whole range of light and dark, squeezed into a band on the words' side of the limit: its shapes and changes of colour stay, softly
    L = dark ? edge - .17 + .17 * L : edge + .015 + (.975 - edge - .015) * L;
    a *= o.chroma; b *= o.chroma;
    let [r, g, bl] = fromOklab(L, a, b).map(lin) as [number, number, number];
    const y = yOf(r, g, bl);
    if (dark && y > SOFT.dark.maxY) { const k = SOFT.dark.maxY / y; r *= k; g *= k; bl *= k; }
    if (!dark && y < SOFT.light.minY) { const t = (SOFT.light.minY - y) / (1 - y); r += (1 - r) * t; g += (1 - g) * t; bl += (1 - bl) * t; }
    px[i * 4] = Math.round(gam(r)); px[i * 4 + 1] = Math.round(gam(g)); px[i * 4 + 2] = Math.round(gam(bl)); px[i * 4 + 3] = 255;
  }
}
/** WCAG contrast of two sRGB colours (0-255). */
export function contrastOf(a: [number, number, number], b: [number, number, number]): number {
  const ya = yOf(lin(a[0]), lin(a[1]), lin(a[2])), yb = yOf(lin(b[0]), lin(b[1]), lin(b[2]));
  return (Math.max(ya, yb) + .05) / (Math.min(ya, yb) + .05);
}
/** A plain colour as a field with its own changes of colour: the colour, and two neighbours of it (hue turned either way, a step lighter and darker), as soft blots. */
export function fieldColours(hex: string | undefined): [string, string, string] {
  const h = /^#([0-9a-f]{6})$/i.exec(hex ?? '')?.[1] ?? '7c6cf0';
  const [L, a, b] = toOklab(parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4), 16));
  const C = Math.max(.06, Math.hypot(a, b)), hue = Math.atan2(b, a), turn = (d: number, dl: number) => { const x = hue + d * Math.PI / 180; return `rgb(${fromOklab(Math.max(.2, Math.min(.9, L + dl)), C * Math.cos(x), C * Math.sin(x)).map(Math.round).join(' ')})`; };
  return [turn(0, 0), turn(28, .08), turn(-30, -.06)];
}
