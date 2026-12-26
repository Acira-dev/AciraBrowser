/**
 * Site glow (beta.13 study, item 19, part B step 2). DEV PROTOTYPE, off unless the dev flag is set (siteTint.ts).
 *
 * The founder's direction: instead of colouring the sidebar and top bar, extend the glow the New Tab page already draws from its
 * artwork (`.nt-glow`: three soft radial washes of the picture's own colours, 12% opacity) to websites, so the site's colour
 * glows into the sidebar. The native page view is drawn ABOVE the interface, so the glow can only live in the interface layers
 * round and behind the page: it is painted from the page's edges outward over the sidebar column, the band above the page and the
 * strip below it, and the page covers its own side of every wash.
 *
 * Colour source: researcher A's ACCENT pipeline (a glow is an accent, not a surface): the favicon's brand colour (saturated, neither
 * near-black nor near-white), else the manifest colour, else theme-color, else the sampled top edge, else NO glow (white-tile icons
 * on white sites have no brand colour and the glow is absent, not black). `glowColour(..., 'surface-first')` is the order the
 * the team listed (theme-color, edge, favicon) for comparison.
 *
 * Safety: the wash colour is held to the finish's lightness band (same rule as siteTint.ts) and the PEAK composite (the layer at its
 * full opacity over the finish's frame) is gated like a tint frame: ink and secondary ink AA, accent and marker 3:1.
 * With the tabs along the top the gate also counts the row the wash's middle lies on (GlowRow): there the light is turned down first.
 */
import { compositeColor, contrast, fromOklch, mix, toOklch } from './colorMath';
import { frameReadability, siteTintStates, type SiteTintBase } from './siteTint';

export interface GlowSources { favicon?: string; manifest?: string; themeColor?: string; edge?: string }
export type GlowOrder = 'accent' | 'surface-first';
/** A colour a person would call the site's colour: saturated, not near-black, not near-white. */
export function isBrandColour(hex: string | undefined): hex is string {
  if (!hex || !/^#[\da-f]{6}$/i.test(hex)) return false;
  const [L, C] = toOklch(hex);
  return C >= .06 && L >= .3 && L <= .92;
}
export function glowColour(sources: GlowSources, order: GlowOrder = 'accent'): { color?: string; from?: keyof GlowSources } {
  const sequence: (keyof GlowSources)[] = order === 'accent' ? ['favicon', 'manifest', 'themeColor', 'edge'] : ['themeColor', 'edge', 'favicon', 'manifest'];
  for (const key of sequence) if (isBrandColour(sources[key])) return { color: sources[key], from: key };
  return {};
}

/** Layer opacity at the named strengths (the New Tab's own is .12 over a plain page; the frame sits under a veil, so more). */
export const SITE_GLOW_LEVELS = { soft: .3, rich: .55 } as const;
/** The setting's two levels as the request's strength (layer opacity .12 + .43 x strength: Soft .30, Rich .55). */
export const SITE_GLOW_STRENGTH = { soft: .42, rich: 1 } as const;
/** The edge light (Beta 14, F5) is a thin shape on the sidebar's edge, so Soft has to be SEEN too: its sidebar layers take a larger share of the range than the frame's washes do
 *  (layer opacity .12 + .43 x strength: Soft .40, Rich .55). Gated like every other layer: the peak is held to the readability rules at this opacity. */
export const SITE_EDGE_STRENGTH = { soft: .65, rich: 1 } as const;
/** THE ROW ALONG THE TOP, with the tabs along the top (Beta 15, build 38). The top wash has its middle at 70 % of the width and 30 px down (styles/site-glow.css), which is
 *  on the toolbar row: there the open tab's surface lies on the frame, the address box's own fill on that, and "Review"'s plate on the box. The gate below asked whether the
 *  frame's ink reads on a selected row in the light; it did not count those three layers, and on Rich the address box came out so light that "Review" fell to 4.2:1 pressed
 *  and, by sums, the address itself to 3.8 on some of your own colours (read in the app, 25 Dec). What the page wears there, as the engine reads it; absent with the tabs in
 *  the sidebar, where the row is bare and nothing was short. */
export interface GlowRow {
  /** the toolbar's own colour and its ink (--toolbar-rgb as a hex, --toolbar-ink) */
  frame: string; ink: string;
  /** what the open tab's surface lays on the row (white at 10 % on a dark frame, 92 % on a light one), and the address box's fill at rest and under the pointer */
  surface: [string, number]; fills: [string, number][];
  /** the open tab's name, which stands on that surface right under the wash's middle (--frame-text) */
  tab?: string;
  /** "Review": its word, what its plate is made of, and the plate at rest, under the pointer and pressed */
  chip?: { ink: string; tint: string; shares: [number, number, number] };
  /** the top of the frame is a field of your own colours (Glossy: lighter along the top than its own colour) */
  field?: boolean;
}
/** THE APP IS THE MEASURE (the team, 25 Dec). Everything here is fitted to what was read off the running app on a page of a strong colour (an earlier pass, Site
 *  color on Rich, tabs along the top), not to the drawing:
 *  - how much of the wash's middle reaches a word. The toolbar row beside "Review" was seen at (72,71,46) in stock Dark on Matte, (87,88,79) on Glass at 64 % and
 *    (104,108,112) at 40 %: that is two thirds of the middle on the box's row, 24 px under it. The open tab's name stands 12 px over the middle and gets nine tenths
 *    (it read 4.40:1 on Glass at 40 %). */
export const ROW_SHARE = { tab: .9, box: .65 } as const;
/** - what the app's reader gives: about 94 % of the contrast of the colours themselves (thin letters never reach their full ink in a picture: stock Dark on Glass at 64 %
 *    read 5.04 / 4.56 / 4.34 where the colours stand 5.37 / 4.87 / 4.61). So the gate asks 4.9:1 where the app has to read 4.5 with a tenth to spare (the address, the
 *    open tab's name, "Review" at rest and under the pointer; Burgundy in Light on Matte had missed by .03) and 4.6 for "Review" pressed, where the app is asked 4.3: it
 *    lasts a blink, and nobody dims the light for that alone. */
export const ROW_WANT = 4.9, ROW_WANT_PRESSED = 4.6;
/** the light is turned down in steps of this much, by no more than 15 points (Rich's 55 % never under 40 %), and never under the New Tab's own .12 */
export const LIGHT_STEP = .02, LIGHT_LEAST = .12, LIGHT_DOWN_MOST = .15;
/** On a field of your own colours the words go before the light (the team, 25 Dec): a Glossy frame is lighter along the top than its own colour, and at 40 % "Review"
 *  under the pointer still fell short there. So there the light may go down to Soft's own strength, 30 %, and no further for being Rich: Rich is never under Soft. */
export const LIGHT_LEAST_FIELD = .3;
/** - behind a frame of glass: a middling bright desktop, never the brightest. The same three rows give about (75,80) in red and green behind the glass at 64 % and at
 *    40 % alike, with more blue: as light as a grey of #545454 to #585858, three quarters of the way up the range the tint code reckons with under a dark frame (#161616 to
 *    #6e6e6e); under a light frame its middle (#7a7a7a to #f6f6f6; a light frame's ink is dark, a bright desktop only helps it). The gate before took no desktop at all.
 *  - with your own colours the top of the frame is not the toolbar's colour alone: the field's first colour lies there too (--frame-caption). On #a5bd75 on Glossy the row
 *    was seen midway between the two; the gate takes that middle. */
export const DESK_MIDDLE = { dark: '#545454', light: '#b8b8b8' } as const;
const lay = (top: [string, number], under: string) => compositeColor(`rgba(${rgbOf(top[0])} / ${top[1]})`, under);
/** Whether every word of the row reads with the row's frame lit to `lit` (and to `litAtTheTab` where the open tab's name stands, nearer the wash's middle): the open tab's
 *  name on its surface, the address on the box at rest and under the pointer, and "Review" on its plate on the box, at rest, under the pointer and pressed (the last two on
 *  the box as it is under the pointer). */
export function rowReads(row: GlowRow, lit: string, litAtTheTab = lit): boolean {
  const under = lay(row.surface, lit), [rest, hover] = row.fills.map(fill => lay(fill, under)), chip = row.chip;
  if (row.tab && contrast(row.tab, lay(row.surface, litAtTheTab)) < ROW_WANT) return false;
  if (contrast(row.ink, rest) < ROW_WANT || contrast(row.ink, hover) < ROW_WANT) return false;
  if (!chip) return true;
  return contrast(chip.ink, lay([chip.tint, chip.shares[0]], rest)) >= ROW_WANT && contrast(chip.ink, lay([chip.tint, chip.shares[1]], hover)) >= ROW_WANT && contrast(chip.ink, lay([chip.tint, chip.shares[2]], hover)) >= ROW_WANT_PRESSED;
}
/** The row as the page wears it, from the look's own tokens (ui/theme.ts, ui/readableFloor.ts); undefined where one of them is missing. */
export function glowRowFrom(token: (name: string) => string): GlowRow | undefined {
  const triple = (v: string) => /^\d+ \d+ \d+$/.test(v.trim()) ? '#' + v.trim().split(' ').map(n => Number(n).toString(16).padStart(2, '0')).join('') : undefined;
  const fill = (v: string): [string, number] | undefined => { const m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*(?:[/,]\s*([\d.]+)\s*)?\)$/.exec(v.trim()); return m ? ['#' + [m[1], m[2], m[3]].map(n => Number(n).toString(16).padStart(2, '0')).join(''), m[4] === undefined ? 1 : Number(m[4])] : undefined; };
  const own = triple(token('--toolbar-rgb')), ink = triple(token('--toolbar-ink-rgb')), rest = fill(token('--bar-field')), hover = fill(token('--bar-field-hover'));
  if (!own || !ink || !rest || !hover) return undefined;
  const deep = token('--toolbar-tone').trim() === 'dark', veil = Number(token('--toolbar-veil')), caption = token('--frame-caption').trim(), top = /^#[\da-f]{6}$/i.test(caption) ? lay([caption, .5], own) : own;
  const frame = Number.isFinite(veil) && veil < 1 ? lay([top, Math.max(0, veil)], DESK_MIDDLE[deep ? 'dark' : 'light']) : top, field = top !== own;
  const chipInk = token('--bar-chip-ink').trim(), tint = triple(token('--bar-chip-rgb')), shares = ['--bar-chip-rest', '--bar-chip-hover', '--bar-chip-pressed'].map(name => Number(token(name))) as [number, number, number], tab = token('--frame-text').trim();
  return { frame, ink, surface: ['#ffffff', deep ? .1 : .92], fills: [rest, hover], ...(/^#[\da-f]{6}$/i.test(tab) ? { tab } : {}), ...(/^#[\da-f]{6}$/i.test(chipInk) && tint && shares.every(v => v >= 0) && shares[2] > 0 ? { chip: { ink: chipInk, tint, shares } } : {}), ...(field ? { field } : {}) };
}
export interface SiteGlowRequest { color: string; strength: number; /** the row along the top, where the tabs are along the top */ row?: GlowRow }
export interface SiteGlowColors { g1: string; g2: string; g3: string; opacity: number; peak: string; note: 'ok' | 'gated' | 'none' }

/** Screen blend in dark windows (as `.nt-glow`), normal blend in light. The peak is the strongest pixel of the layer. */
export function glowPeak(frame: string, glow: string, opacity: number, dark: boolean) {
  if (!dark) return compositeColor(`rgba(${rgbOf(glow)} / ${opacity})`, frame);
  const f = rgbOf(frame).split(' ').map(Number), g = rgbOf(glow).split(' ').map(Number);
  return '#' + f.map((v, i) => Math.round(255 * (1 - (1 - v / 255) * (1 - opacity * g[i] / 255))).toString(16).padStart(2, '0')).join('');
}
const rgbOf = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(' ');

export function siteGlowColors(request: SiteGlowRequest, base: SiteTintBase): SiteGlowColors {
  const strength = Math.max(0, Math.min(1, request.strength)), [Lc] = toOklch(base.frame), [Ls, Cs, hs] = toOklch(request.color);
  if (strength <= 0 || Cs < .03) return { g1: base.frame, g2: base.frame, g3: base.frame, opacity: 0, peak: base.frame, note: 'none' };
  // Lightness: the finish's band (light: a touch deeper than the frame so the wash reads; dark: a touch brighter, drawn with screen).
  const L1 = base.dark ? Math.min(.46, Lc + .26 + (Ls - .5) * .1) : Math.max(.7, Lc - .16 + (Ls - .6) * .05);
  const hue = (d: number) => hs + d * Math.PI / 180;
  const opacity = .12 + (.55 - .12) * strength; // .12 is the New Tab's own; .55 is the top of the range
  let chroma = Math.min(Cs, base.dark ? .13 : .15), note: SiteGlowColors['note'] = 'ok';
  const make = (c: number) => ({ g1: fromOklch(L1, c, hue(0)), g2: fromOklch(L1 + (base.dark ? .06 : .03), c * .85, hue(16)), g3: fromOklch(L1 - (base.dark ? .06 : .03), c * .85, hue(-16)) });
  let colors = make(chroma), peak = glowPeak(base.frame, colors.g1, opacity, base.dark);
  const ok = (p: string) => { const r = frameReadability(base, p, base.ink, base.muted, base.dark); return r.ink >= 4.5 && r.muted >= 4.5 && r.mutedOk && r.marksOk; };
  for (let i = 0; i < 40 && !ok(peak); i++) { chroma *= .9; note = 'gated'; colors = make(chroma); peak = glowPeak(base.frame, colors.g1, opacity, base.dark); }
  if (!ok(peak)) return { g1: base.frame, g2: base.frame, g3: base.frame, opacity: 0, peak: base.frame, note: 'none' };
  // The row along the top: the top wash is --g2, and ROW_SHARE of it reaches the words (the open tab's name, and the box under it). Where they would not read, the light is turned DOWN, a step at a time, by no more
  // than LIGHT_DOWN_MOST: Rich stays rich (never under 40 %; on a field of your own colours never under Soft's 30 %), its colour is not touched for the row's sake, and it is
  // never switched off for it. A light that reads is left to the digit.
  const row = request.row;
  if (row) { const reads = (at: number) => rowReads(row, glowPeak(row.frame, colors.g2, at * ROW_SHARE.box, base.dark), glowPeak(row.frame, colors.g2, at * ROW_SHARE.tab, base.dark)), least = Math.max(LIGHT_LEAST, Math.min(Math.round((opacity - LIGHT_DOWN_MOST) * 100) / 100, row.field ? LIGHT_LEAST_FIELD : 1)); let light = opacity;
    while (light > least && !reads(light)) light = Math.max(least, Math.round((light - LIGHT_STEP) * 100) / 100);
    if (light < opacity) return { ...colors, opacity: light, peak: glowPeak(base.frame, colors.g1, light, base.dark), note: 'gated' };
  }
  return { ...colors, opacity, peak, note };
}
// kept for the engine's glow states: hover and pressed stay Acira's own opaque steps (they sit over the wash as small patches)
export const glowStates = siteTintStates;
export { contrast, mix };
