import type { Settings } from '../runtime/types';
import { frameColours, frameMaterialOf } from '../runtime/ownColours';
import { contrast, compositeColor, mix, rgb } from './colorMath';
import { diagStops, frameStop, glassStop, pageStop } from './frameField';

/**
 * EVERY WORD READABLE IN EVERY LOOK (Beta 15): the quiet ink of Acira's own pages, and the page's own veil on plain glass.
 *
 * - `--page-quiet`: the ink of every quiet word on a page (a row's line, a value, a hint in an empty field, a count, a time). It is the larger of "as it was" and "what reads"
 *   (the team, 24 Dec: no word gets weaker than it was before this rule): it starts at the greys the pages always had (#c0c3ca on dark, #4b4e57 on light, the second ink's; .9 of the ink on the clear dark
 *   glass) and moves towards the page's own ink ONLY as far as this look needs: 4.5:1 on the ground, on a card over it, on a row of
 *   that card under the pointer and pressed, and in a field in it, over both ends of what the window's glass shows (ui/semanticColors.ts acrylicRange) and on every colour of the person's field. So Matte and Glossy
 *   without colours keep today's grey to the level, and a pale field or a see-through one gets a firmer one. Over a raw white (dark) or raw black (light) desktop it holds 3:1.
 * - `--page-quiet-2`: the same for the full chat, the agent's own pages the library pages, the New Tab without a picture behind it and the hint in an empty
 *   field, whose quiet words were shares of the ink (.78 to .84), firmer than Settings' greys.
 * - `--page-veil-top` / `--page-veil-bottom`: on plain glass, how much of the page's own colour lies over the window's veil: the figure of settings/look/look.css (`--sx-shown`), more only where the ink at its
 *   firmest would not hold. That is a light page over a deep finish's frame (Burgundy, Navy, Sky, the greens, Deep Purple, Graphite in Light: the window's own burgundy stood under dark words, 1:1).
 * - `--page-danger`, `--page-warning`, `--page-success`, `--page-link`: the words of one meaning, on the same grounds.
 * tests/readable-every-look.test.ts holds all of it for every look.
 */
export interface PageLook { settings: Partial<Settings>; dark: boolean; windowFinish?: string; surface: string; chrome: string; ink: string; veilTop: number; veilBottom: number; reduced: boolean; meanings: Record<string, string> }
/** How much of the desktop the pages show on plain glass (the one figure of that ground; look.css says the same). */
export const PAGE_SHOWN = { dark: .3, light: .32 } as const;
export const PLAIN_PAGE = .8;
const RANGE = { dark: ['#161616', '#6e6e6e'], light: ['#7a7a7a', '#f6f6f6'] } as const, RAW = { dark: '#ffffff', light: '#000000' } as const;
/** What lies between the ground and a quiet word: nothing, a card, its row under the pointer, its row pressed, a field in it, the search under the pointer (settings/look/look.css, agent-ui/parts.css). */
export const PAGE_FILLS = {
  dark: [[], ['rgb(255 255 255 / .08)'], ['rgb(255 255 255 / .08)', 'rgb(255 255 255 / .07)'], ['rgb(255 255 255 / .08)', 'rgb(255 255 255 / .11)'], ['rgb(255 255 255 / .133)']],
  light: [[], ['rgb(20 24 40 / .05)'], ['rgb(20 24 40 / .05)', 'rgb(20 24 40 / .045)'], ['rgb(20 24 40 / .05)', 'rgb(20 24 40 / .08)'], ['rgb(20 24 40 / .05)', 'rgb(20 24 40 / .05)']],
} as const;
const SEED = { dark: '#c0c3ca', light: '#4b4e57' } as const, FIRMEST = { dark: .7, light: .25 } as const;
/** The quiet words as they were before this rule, as shares of the ink: the full chat's and the agent's pages' second ink (the library pages', the New Tab's and a hint's were .78 to .82), and every page's on the clear dark glass.
 *  Settings had the solid greys of SEED. */
const WAS = { solid: 0, agent: .84, clearDark: .9 } as const;
const triple = (hex: string) => rgb(hex).join(' ');
interface Back { color: string; min: number }

/** The frame as the window paints it, over what its glass shows. */
function frameBacks(look: PageLook, mode: 'dark' | 'light'): Back[] {
  const colours = look.windowFinish ? [] : frameColours(look.settings as Settings), material = frameMaterialOf(look.settings as Settings), dark = look.dark;
  const stops = colours.length >= 2 ? diagStops(colours, dark, material === 'glass' ? glassStop : frameStop).map(s => s.color) : [look.chrome];
  if (material !== 'glass' || look.veilTop >= 1) return stops.flatMap(color => [{ color, min: 4.5 }, ...(material === 'glossy' ? [{ color: mix('#ffffff', color, dark ? .07 : .42), min: 4.5 }] : [])]);
  const alphas = colours.length >= 2 ? [(look.veilTop + look.veilBottom) / 2] : [look.veilTop, look.veilBottom];
  return stops.flatMap(color => alphas.flatMap(a => [...RANGE[mode].map(back => ({ color: compositeColor(`rgb(${triple(color)} / ${a})`, back), min: 4.5 })), { color: compositeColor(`rgb(${triple(color)} / ${a})`, RAW[mode]), min: 3 }]));
}

export function pageInkTokens(look: PageLook): Record<string, string> {
  const mode = look.dark ? 'dark' : 'light', { surface, ink } = look, s = look.settings, colours = look.windowFinish || s.colourSource === 'off' ? [] : frameColours(s as Settings), material = frameMaterialOf(s as Settings), full = look.veilTop >= 1;
  const words = (k: number) => mix(ink, SEED[mode], k), fills = PAGE_FILLS[mode], laid = (color: string, list: readonly string[]) => list.reduce((under, fill) => compositeColor(fill, under), color);
  const reads = (word: string, backs: Back[]) => backs.every(b => fills.every(list => contrast(word, laid(b.color, list)) >= b.min));
  const shown = 1 - PAGE_SHOWN[mode], wanted = (frame: number) => Math.max(0, 1 - (1 - shown) / Math.max(.01, 1 - frame));
  const over = (a: number, backs: Back[]) => backs.map(b => ({ color: compositeColor(`rgb(${triple(surface)} / ${a})`, b.color), min: b.min }));
  const out: Record<string, string> = {}; let backs: Back[], clear = false;
  // the same choice as PageGround.tsx: less transparency, a private window, the person's field (in dark Glass the window's own; one colour on Matte its plain colour), then plain glass or the plain page
  if (look.reduced && (look.windowFinish || colours.length || material !== 'glass')) backs = [{ color: surface, min: 4.5 }];
  else if (look.windowFinish) backs = over(PLAIN_PAGE, frameBacks(look, mode));
  else if (colours.length) backs = look.dark || material === 'glossy' || (material === 'matte' && colours.length > 1) ? frameBacks(look, mode) : (colours.length > 1 ? diagStops(colours, false, pageStop).map(s => s.color) : [pageStop(colours[0]!, false)]).map(color => ({ color, min: 4.5 }));
  else if (material !== 'glass') backs = [{ color: surface, min: 4.5 }];
  else {
    const one = (veil: number) => { const under = frameBacks({ ...look, veilTop: veil, veilBottom: veil }, mode); let a = wanted(veil); while (a < 1 && !reads(words(FIRMEST[mode]), over(a, under))) a = Math.min(1, a + .01); return { a: +a.toFixed(3), under }; };
    const top = one(look.veilTop), foot = one(look.veilBottom);
    out['--page-veil-top'] = `${top.a}`; out['--page-veil-bottom'] = `${foot.a}`; backs = [...over(top.a, top.under), ...over(foot.a, foot.under)];
    if (full) backs.push({ color: surface, min: 4.5 });   // 100 % and less transparency are one look (D202): one ink for the solid page and for the frame's own colour under it
    else clear = look.dark;
  }
  // "as it was" is held on what the window's glass shows; over a raw white or black desktop, which no system glass shows, the words hold 3:1
  const cells = backs.flatMap(b => fills.map(list => ({ c: laid(b.color, list), min: b.min + .05, seen: b.min >= 4.5 })));   // .05: a colour is rounded to whole levels where it is painted
  const quiet = (was: number) => {
    const share = `rgb(${triple(ink)} / ${clear ? Math.max(was, WAS.clearDark) : was})`, need = cells.map(cell => Math.max(cell.min, cell.seen ? contrast(compositeColor(share, cell.c), cell.c) + .03 : 0));
    let k = 0; while (k < 1 && !cells.every((cell, i) => contrast(words(k), cell.c) >= need[i]!)) k = Math.min(1, k + .05);
    return words(k);
  };
  out['--page-quiet'] = quiet(WAS.solid); out['--page-quiet-2'] = quiet(WAS.agent);
  const cards = (word: string) => backs.every(b => fills.slice(0, 3).every(list => contrast(word, laid(b.color, list)) >= b.min + .05)), end = look.dark ? '#ffffff' : '#16181c';
  for (const [name, seed] of Object.entries(look.meanings)) { let step = 0; while (step < 1 && !cards(mix(end, seed, step))) step += .05; out[`--page-${name}`] = mix(end, seed, Math.min(1, step)); }
  return out;
}
