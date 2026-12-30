/**
 * EVERY WORD READABLE IN EVERY LOOK (Beta 15), the themes' part: how firm the sidebar's quiet words must be in one theme.
 *
 * A theme's side light (bake.ts frame()) lifts the frame beside the page, where counts stand and long names end: white at 44 % read 2.3:1 there. So the engine reads the baked light over the theme's own
 * field, at three sidebar widths and all the way down, and gives the least share of the ink that keeps 4.5:1: for a name or a label (it ends before the row's controls) and for a count (it stands at the
 * row's end). Both follow the person's Light dial (--tpl-light-k, 50 to 140 %): firmer only as the light gets stronger. Worked out from the picture itself, so a new theme has its own figures the day it is added.
 * The layer sets the sidebar's five quiet inks from these (layer/template-layer.css, section G). Held by tests/readable-themes.test.ts.
 */
import type { Picture } from './bake';
import { rgb } from '../ui/colorMath';
import type { Settings } from '../runtime/types';
import { frameAngleOf, frameColours, frameMaterialOf } from '../runtime/ownColours';
import { diagColourAt, diagPlace, diagStops, fieldStops, frameStop, glassStop, shineAt } from '../ui/frameField';
import { acrylicRange } from '../ui/semanticColors';

export const WORD_BAR = 4.65, DIAL_TOP = 1.4;
/** The ink of the frame's words, night and day (themeTokens' own `--ink` for a theme; the test holds them equal), and the least a quiet word and a name at rest have on any frame. */
export const WORD_INK = { dark: [255, 255, 255], light: [20, 21, 24] } as const, WORD_FLOOR = { dark: { quiet: .58, rest: .66 }, light: { quiet: .68, rest: .76 } } as const;
const lin = (v: number) => { const s = v / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4; };
const lum = (c: readonly number[]) => .2126 * lin(c[0]!) + .7152 * lin(c[1]!) + .0722 * lin(c[2]!);
const over = (top: RGB, alpha: number, under: RGB): RGB => [0, 1, 2].map(i => top[i]! * alpha + under[i]! * (1 - alpha)) as RGB;
const WINDOW = { w: 1360, h: 800 }, SIDEBARS = [168, 240, 312], NAME_ENDS = 34, COUNT_ENDS = 10;

export interface WordInks { name: [number, number]; count: [number, number] }
/** The least share of the ink for a name and for a count, [as made, at the dial's top]. */
export function sidebarWords(light: Picture, colours: string[], dark: boolean): WordInks {
  const stops = diagStops(colours, dark, frameStop), ink = WORD_INK[dark ? 'dark' : 'light'];
  // the places read: every 24 px down and across, the row's end always (the light is brightest there); the field's colour at each is worked out once
  const places = SIDEBARS.flatMap(wide => { const out: { x: number; wide: number; under: readonly number[]; at: number }[] = [];
    for (let y = 40; y < WINDOW.h; y += 24) for (const x of [12, 36, 60, 84, 108, 132, 156, 180, 204, 228, 252, 276, wide - NAME_ENDS, wide - COUNT_ENDS]) if (x <= wide - NAME_ENDS || x === wide - COUNT_ENDS)
      out.push({ x, wide, under: rgb(diagColourAt(stops, diagPlace(x, y, WINDOW.w, WINDOW.h))), at: (Math.min(light.h - 1, Math.floor(y / WINDOW.h * light.h)) * light.w + Math.min(light.w - 1, Math.floor(x / (wide * 2.2) * light.w))) * 4 });
    return out; });
  const worst = (ends: number, dial: number): number => {
    let ground: number[] = [], found = dark ? -1 : 2;
    for (const p of places) if (p.x <= p.wide - ends) {
      const a = light.px[p.at + 3]!, c = [0, 1, 2].map(k => Math.min(255, light.px[p.at + k]! * 255 * dial) * a + p.under[k]! * (1 - a)), l = lum(c);
      if (dark ? l > found : l < found) { found = l; ground = c; }
    }
    for (let share = .3; share < 1; share += .01) { const word = lum(ink.map((v, k) => v * share + ground[k]! * (1 - share))); if ((Math.max(word, found) + .05) / (Math.min(word, found) + .05) >= WORD_BAR) return share; }
    return 1;
  };
  // between the two places the need rises in a curve (the light's brightest colour stops at white first): the line is laid over its middle too
  const pair = (ends: number): [number, number] => { const made = worst(ends, 1), half = worst(ends, (1 + DIAL_TOP) / 2); return [made, Math.min(1, Math.max(worst(ends, DIAL_TOP), 2 * half - made))]; };
  return { name: pair(NAME_ENDS), count: pair(COUNT_ENDS) };
}
/** The shares at one place of the dial: as made up to 100 %, then in a straight line to its top. */
export const shareAt = ([made, top]: readonly [number, number], floor: number, dial = 1): number => Math.max(floor, made + Math.max(0, top - made) * Math.max(0, dial - 1) / (DIAL_TOP - 1));
const css = ([made, top]: readonly [number, number], floor: number, more = 0) => `max(${floor}, ${+(made + more).toFixed(2)} + ${+(Math.max(0, top - made) / (DIAL_TOP - 1)).toFixed(3)} * max(0, var(--tpl-light-k, 1) - 1))`;
/** The rule the engine writes after the pack's own variables. A name at rest stays a step firmer than a quiet word. */
export const REST_STEP = .04;
export const wordsRule = (name: string, words: WordInks, dark: boolean): string => { const floor = WORD_FLOOR[dark ? 'dark' : 'light'];
  const own = (figure: string, id: string, more = 0) => figure.replace(/^max\(/, `max(${more ? `var(--tpl-mix-${id}, 0) + ${more}` : `var(--tpl-mix-${id}, 0)`}, `);
  return `:root[data-template="${name}"][data-template][data-template] .app.style-acira{--tpl-word:${own(css(words.name, floor.quiet), 'word')};--tpl-word-count:${own(css(words.count, floor.quiet), 'count')};--tpl-word-rest:${own(css(words.name, floor.rest, REST_STEP), 'word', REST_STEP)}}`; };

/* A THEME IN A MIX (the person's own colour, a finish, Glossy or Glass, chosen while the theme is on). The side light is the theme's, the frame under it is not: the figures above were read on the theme's own
   field. So the engine also writes the side light down in short, with the sheet (a comment, cached with it), and the root component reads the words over the frame that is really there, place by place: its
   colour or field, Glossy's shine, its veil over both ends of the desktop range, and the light over that. The result goes on <html> as --tpl-mix-word and --tpl-mix-count, and the rule above takes the larger,
   so a word is never quieter for it. Where even the full ink would not read, the side light steps back for that mix (--tpl-light-k), only as far as the words need. */
export type Lamp = readonly [x: number, y: number, r: number, g: number, b: number, a: number];
export interface Lamps { name: Lamp[]; count: Lamp[] }
/** The side light where names and counts stand, at three sidebar widths: of every 64 px down, the place where it is hardest on a word (`day`: a dark word loses to a dark light, a white one to a bright one). */
export function lampsOf(light: Picture, day: boolean): Lamps {
  const read = (places: (wide: number) => number[]): Lamp[] => SIDEBARS.flatMap(wide => places(wide).flatMap(x => Array.from({ length: 12 }, (_, band) => { let worst: Lamp | null = null, most = -1;
    for (let y = 36 + band * 64; y < 36 + (band + 1) * 64; y += 4) { const i = (Math.min(light.h - 1, Math.floor(y / WINDOW.h * light.h)) * light.w + Math.min(light.w - 1, Math.floor(x / (wide * 2.2) * light.w))) * 4, c = [0, 1, 2].map(k => Math.round(Math.min(1, light.px[i + k]!) * 255)), a = light.px[i + 3]!, weight = a * (day ? 1.02 - lum(c) : .02 + lum(c));
      if (weight > most) { most = weight; worst = [Math.round(x), y, ...c, +a.toFixed(3)] as unknown as Lamp; } }
    return worst!; })));
  return { name: read(wide => [wide * .35, wide * .65, wide - NAME_ENDS]), count: read(wide => [wide - COUNT_ENDS]) };
}
export const lampsLine = (light: Picture, day: boolean): string => `/*tpl-lamps ${JSON.stringify(lampsOf(light, day))}*/`;
export function lampsIn(sheet: string): Lamps | null { const m = /\/\*tpl-lamps (\{[^*]*\})\*\//.exec(sheet); if (!m) return null; try { return JSON.parse(m[1]!) as Lamps; } catch { return null; } }

type RGB = [number, number, number];
/** The desktop behind a frame that is not solid: both ends of the range the tint code reckons with read 4.5:1, a raw white or raw black one (no system glass shows it) 3:1. */
const behindOf = (dark: boolean): [RGB, number][] => [...acrylicRange[dark ? 'dark' : 'light'].map(c => [rgb(c) as unknown as RGB, WORD_BAR] as [RGB, number]), [dark ? [255, 255, 255] : [0, 0, 0], 3.05]];
/** The frame as it is painted at a place of the window (1360 x 800), over each desktop, and what a word there must read at. `t`: the window's own tokens (themeTokens), `dark`: its appearance. */
export function frameAt(s: Settings, t: Record<string, string>, dark: boolean): (x: number, y: number) => [RGB, number][] {
  const own = s.sidebarColor ? [] : frameColours(s), angle = frameAngleOf(s), material = frameMaterialOf(s), side = (t['--sidebar-rgb'] ?? '').trim().split(/[\s,]+/).map(Number) as RGB;
  const stops = own.length > 1 ? diagStops(own, dark, material === 'glass' ? glassStop : frameStop, angle) : own.length && material === 'glossy' ? fieldStops(own, material, dark) : null;
  const veil = (v: string | undefined) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 1; }, top = veil(t['--chrome-veil-top']), foot = veil(t['--chrome-veil-bottom']), solid = top >= 1 && foot >= 1, behind = behindOf(dark);
  return (x, y) => { const down = y / WINDOW.h; let c = stops ? rgb(diagColourAt(stops, own.length > 1 ? diagPlace(x, y, WINDOW.w, WINDOW.h, angle) : down)) as unknown as RGB : side;
    if (own.length > 1 && material === 'glossy') c = over([255, 255, 255], shineAt(down, dark), c);
    return solid ? [[c, WORD_BAR]] : behind.map(([d, bar]) => [over(c, own.length > 1 ? (top + foot) / 2 : top + (foot - top) * down, d), bar]); };
}
export interface MixWords { word: number; count: number; /** the side light's strength the words read at: the person's own Light dial, or less */ light: number }
/** Everything mixWords reads of a look, as one line: the same line, the same figures. The app hands in a new settings object and new tokens on every redraw of the window, so the root component reckons again only when
 *  this line (or the side light) changes. A value mixWords comes to read belongs here too (tests/theme-words-once.test.ts reads both and compares). */
export const mixLook = (s: Settings, t: Record<string, string>, dark: boolean, dial = 1): string =>
  JSON.stringify([dark, dial, !!s.sidebarColor, frameColours(s), frameAngleOf(s), frameMaterialOf(s), t['--sidebar-rgb'], t['--sidebar-ink-rgb'], t['--chrome-veil-top'], t['--chrome-veil-bottom']]);
/** The least shares for this mix, and how strong its side light may be. `dial`: the Light dial (1 as made). */
export function mixWords(lamps: Lamps, s: Settings, t: Record<string, string>, dark: boolean, dial = 1): MixWords {
  const ink = (t['--sidebar-ink-rgb'] ?? '').trim().split(/[\s,]+/).map(Number) as RGB, frame = frameAt(s, t, dark);
  if (ink.length !== 3 || ink.some(Number.isNaN) || !t['--sidebar-rgb']) return { word: 0, count: 0, light: dial };
  const need = (list: Lamp[], k: number): number => { let most = 0;
    for (const [x, y, r, g, b, a] of list) for (const [under, bar] of frame(x, y)) { const ground = over([r, g, b].map(v => Math.min(255, v * Math.max(1, k))) as RGB, a * Math.min(1, k), under), base = lum(ground) + .05;
      const reads = (share: number) => { const word = lum(over(ink, share, ground)) + .05; return Math.max(word, base) / Math.min(word, base) >= bar; };
      if (reads(most)) continue; if (!reads(1)) return 2; let lo = most, hi = 1; for (let i = 0; i < 9; i++) { const mid = (lo + hi) / 2; if (reads(mid)) hi = mid; else lo = mid; } most = hi; }
    return Math.min(1, Math.ceil(most * 100) / 100); };
  for (let k = dial; ; k = Math.max(0, +(k - .1).toFixed(2))) { const word = need(lamps.name, k), count = need(lamps.count, k); if (Math.max(word, count) <= .96 || k <= 0) return { word: Math.min(1, word), count: Math.min(1, count), light: k }; }
}
