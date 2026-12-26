import { fromOklch, toOklch } from './colorMath';

/**
 * The colour picker's model (b149, the picker made graphical): a HUE control and a FIELD across the colour's colourfulness (left grey, right as full as the
 * screen can show at that light) and down its light (top pale, foot deep), in OKLCH, so equal steps look equal. Every point of the field is a colour the screen
 * can show: across is the share of the most colourful one at that light and hue (`maxChroma`), never a clipped one. Pure: a test holds it.
 */
export const LIGHT_TOP = 1, LIGHT_FOOT = .16;
const rad = (deg: number) => (deg * Math.PI) / 180;
/** Linear sRGB of an OKLCH colour (h in radians): the same matrices as ui/colorMath.ts fromOklch. */
function linear(L: number, C: number, h: number): [number, number, number] {
  const a = C * Math.cos(h), b = C * Math.sin(h);
  const l = (L + .3963377774 * a + .2158037573 * b) ** 3, m = (L - .1055613458 * a - .0638541728 * b) ** 3, s = (L - .0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s, -.0041960863 * l - .7034186147 * m + 1.707614701 * s];
}
const inside = (v: [number, number, number]) => v.every(c => c >= -1e-6 && c <= 1 + 1e-6);
/** The most colourful the screen can show at light L and hue (degrees). */
export function maxChroma(L: number, hue: number): number {
  const h = rad(hue); let low = 0, high = .4;
  for (let i = 0; i < 18; i++) { const mid = (low + high) / 2; if (inside(linear(L, mid, h))) low = mid; else high = mid; }
  return low;
}
export const lightOf = (y: number) => LIGHT_FOOT + (LIGHT_TOP - LIGHT_FOOT) * Math.min(1, Math.max(0, y));
/** The colour at a hue (0 to 360) and a point of the field (x 0 grey to 1 fullest, y 0 deep to 1 pale). */
export function pickColour(hue: number, x: number, y: number): string {
  const L = lightOf(y);
  return fromOklch(L, Math.min(1, Math.max(0, x)) * maxChroma(L, hue), rad(((hue % 360) + 360) % 360));
}
/** Where a colour sits: its hue, and its point in the field. A grey keeps the hue it is given (it has none of its own). */
export function pickPoint(hex: string, hue = 270): { hue: number; x: number; y: number } {
  const [L, C, h] = toOklch(hex), deg = (((h * 180) / Math.PI) % 360 + 360) % 360, grey = C < .002;
  const y = Math.min(1, Math.max(0, (L - LIGHT_FOOT) / (LIGHT_TOP - LIGHT_FOOT)));
  const at = grey ? hue : Math.round(deg * 10) / 10, max = maxChroma(lightOf(y), at);
  return { hue: at, x: grey || max <= 0 ? 0 : Math.min(1, C / max), y };
}
const encode = (v: number) => { const c = Math.min(1, Math.max(0, v)); return Math.round((c <= .0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - .055) * 255); };
/** The field's pixels for a hue (RGBA, `w` x `h`), for a canvas: one row per light, each row from grey to its fullest. */
export function fieldPixels(hue: number, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4), hr = rad(hue);
  for (let row = 0; row < h; row++) {
    const L = lightOf(1 - row / Math.max(1, h - 1)), max = maxChroma(L, hue);
    for (let col = 0; col < w; col++) {
      const [r, g, b] = linear(L, (col / Math.max(1, w - 1)) * max, hr), i = (row * w + col) * 4;
      out[i] = encode(r); out[i + 1] = encode(g); out[i + 2] = encode(b); out[i + 3] = 255;
    }
  }
  return out;
}
/** The hue control's colours: twelve stops round the wheel at one light and colourfulness the screen can show at every hue. */
export const HUE_STOPS = Array.from({ length: 13 }, (_, i) => fromOklch(.74, .13, rad(i * 30)));
