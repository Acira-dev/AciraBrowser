import { acrylicRange } from './semanticColors';

/* READABLE, the frame (the founder, 24 Dec: "every word, in every look"; the bar: every word 4.5:1, quiet words too, every glyph that means something 3:1).
 * Two rules, reckoned for each look from its own tokens. Pure: tokens in, tokens out; no existing token is changed.
 *
 * 1. THE INK IS RAISED FIRST. The frame's quiet inks (a resting tab's name, the labels and notes, the counts, a sleeping tab) are shares of the frame's own ink, the same share in
 *    every look, 42 to 76 %. A share that reads on the plain dark frame does not on thin glass over a grey desktop or on a deep finish in Light. Each look gets the least share at
 *    which its ink reads 4.5:1 on the weakest ground its words can stand on, and the stylesheet never goes under it (styles/agent-soft-look.css: max(its own share, the floor)).
 *    A look whose own share already reads keeps it to the digit; an ink is never weaker than it was.
 *      --side-ink-floor   the sidebar's ink        --bar-ink-floor   the toolbar's ink
 * 2. THEN THE FILL UNDER THE WORDS GOES AWAY FROM THE INK, only where the FULL ink would not read 4.5:1 on it (the team, 24 Dec). A step is a little of the ink laid under
 *    a word: a row under the pointer, pressed or open; the address box's own fill. On most frames that is harmless. On some of your own colours on Glossy, and in the address box
 *    on thin glass over a bright desktop or under an open tab along the top, the step lifts the ground so far that even the full ink falls short. There the step is laid in the
 *    other colour (dark under white ink), as strong as it was or as strong as 4.5:1 needs (in the address box for its weakest word, the hint). The ground itself, and the opacity the person chose, are never touched.
 *      --side-step-rgb, --side-open, --side-hover, --side-pressed   what the sidebar's plates are made of and how strong (the look's own: the step toward the ink at .12 / .05 / .08;
 *                         weaker, or the other colour, only where rule 2 says so, and never so that the open row cannot be told from the frame: sidePlates)
 *      --side-accent-ink, --bar-accent-ink   the accent as an ink on the sidebar and on the toolbar (the look's own accent ink where it reads; raised toward the frame's ink where not)
 *      --bar-chip-ink, --bar-chip-rgb, --bar-chip-rest / -hover / -pressed   "Review" in the address box: its word, what its plate is made of and how strong (chipFor)
 *      --side-mark-floor, --side-sleeping-icon   the least share of the sidebar's ink that stands 3:1 as a mark; a sleeping tab's icon never under it
 *      --side-accent-mark, --bar-accent-mark     the accent as a mark (a dot)
 *      --side-accent-plate, --bar-accent-plate   the plate of the tab where the agent needs you on a dark frame: one colour at a strength of its own (plateOver)
 *      --bar-accent-plate-open   that plate on the OPEN tab along the top, where it lies on the open tab's own surface: only as weak as the ink needs (plateOnOpen)
 *      --bar-field, --bar-field-hover, --bar-field-focus   the address box's fills (the look's own steps of the ink, .07 / .09 / .07; the other colour where rule 2 says so)
 * The grounds: the frame's colour (and the colours of its field, with your own colours) under its veil, over both ends of the desktop range the tint code itself reckons with
 * (semanticColors.ts acrylicRange); opaque where the look is. The address box is also reckoned over the shared desktop picture's own darkest and brightest (it lies along the
 * top, over the brightest part), and with the open tab's surface under it, as with tabs along the top. */
type RGB = [number, number, number];
export const WORDS = 4.5, GLYPHS = 3;   // the bar: every word, every glyph that means something
/** the steps of the frame's ink a word can stand on: a row under the pointer, pressed, open (styles/agent-soft-look.css) */
export const STEPS = { hover: .05, pressed: .08, open: .12 } as const;
/** the shared desktop picture as it shows under glass (the Mac's vibrancy): its darkest and its brightest half per cent */
export const SHARED_DESK = { dark: ['#0e4b1f', '#83a81f'], light: ['#508e5f', '#c4eb5e'] } as const;
/** the address box's own steps under the look: at rest, under the pointer, with the caret in it (styles/agent-soft-look.css) */
export const FIELD = { rest: .07, hover: .09, focus: .07 } as const;
/** the weakest word that stands in the address box: its hint, 88 % of the box's ink (styles/fields.css); the address's own quiet part is 92 % */
export const BOX_QUIET = .88;
/** the open tab's surface, which the toolbar row takes with tabs along the top (styles/toolbar-controls.css --tab-surface) */
export const TAB_SURFACE = { dark: .10, light: .92 } as const;
const triple = (s: string | undefined): RGB | null => { const m = (s ?? '').trim().match(/^([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)$/); return m ? [+m[1], +m[2], +m[3]] : null; };
const hex = (h: string): RGB => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)) as RGB;
export const lum = (c: RGB) => { const f = (v: number) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(c[0]) + .7152 * f(c[1]) + .0722 * f(c[2]); };
export const ratio = (a: RGB, b: RGB) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
export const over = (top: RGB, alpha: number, under: RGB): RGB => top.map((v, i) => v * alpha + under[i] * (1 - alpha)) as RGB;
export const fillOf = (s: string | undefined): [RGB, number] | null => { const m = (s ?? '').match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[/,]\s*([\d.]+)\s*)?\)/); return m ? [[+m[1], +m[2], +m[3]], m[4] === undefined ? 1 : +m[4]] : null; };
const BLACK: RGB = [0, 0, 0], WHITE: RGB = [255, 255, 255];
/** the colour that lies away from an ink: black for a light ink, white for a dark one */
export const awayFrom = (ink: RGB): RGB => lum(ink) > .18 ? BLACK : WHITE;

/** Every ground the words of one part of the frame can stand on in this look, before any step or fill. */
export function frameGrounds(t: Record<string, string>, dark: boolean, part: 'side' | 'bar', plain = false): RGB[] {
  const base = triple(t[part === 'side' ? '--sidebar-rgb' : '--toolbar-rgb']); if (!base) return [];
  const veils = (part === 'side' ? [t['--chrome-veil-top'], t['--chrome-veil-bottom']] : [t['--toolbar-veil']]).map(v => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 1; });
  // the field's own colours (your own colours): its first colour under the rim (--frame-caption), its last, its low corner. NOT --frame-top-rgb: on Glossy that is the 1 px rim along
  // the window's top, which no word stands on (reckoned with it, 115 looks seemed to need their steps turned; at the open row white read 8.7:1 all along)
  const first = /^#[\da-f]{6}$/i.test(t['--frame-caption'] ?? '') ? hex(t['--frame-caption']) : null;
  const colours = [base, ...(first ? [first] : []), ...['--frame-bottom-rgb', '--frame-corner-low-rgb'].map(k => triple(t[k])).filter((c): c is RGB => !!c)];
  const mode = dark ? 'dark' : 'light';
  const behind = veils.every(v => v >= 1) ? [BLACK] : [...acrylicRange[mode], ...(part === 'bar' && !plain ? SHARED_DESK[mode] : [])].map(hex);
  const out: RGB[] = []; for (const c of colours) for (const v of veils) for (const d of behind) out.push(over(c, v, d));
  if (part === 'bar' && !plain) { const surface = TAB_SURFACE[t['--toolbar-tone'] === 'dark' ? 'dark' : 'light']; for (const g of [...out]) out.push(over(WHITE, surface, g)); }
  return out;
}
/** The least share of `ink` that reads `want`:1 on every ground, also with `step` of `stepColour` laid under the word. 1 where even the full ink does not. */
export function inkFloor(ink: RGB, grounds: RGB[], step = 0, stepColour: RGB = ink, want = WORDS): number {
  let floor = 0;
  for (const g of grounds) for (const under of step ? [g, over(stepColour, step, g)] : [g]) {
    if (ratio(ink, under) < want) return 1;
    let lo = 0, hi = 1; for (let i = 0; i < 16; i++) { const mid = (lo + hi) / 2; if (ratio(over(ink, mid, under), under) >= want) hi = mid; else lo = mid; }
    floor = Math.max(floor, hi);
  }
  return Math.min(1, Math.ceil(floor * 100 + .5) / 100);   // rounded up, half a point to spare
}
/** Rule 2 for one fill: the look's own, or the other colour as strong as it was or as 4.5:1 needs, where the full ink would not read on the look's own. */
export function fillAway(ink: RGB, grounds: RGB[], own: [RGB, number], share = 1, want = WORDS): { colour: RGB; alpha: number; moved: boolean } {
  const reads = (colour: RGB, alpha: number) => grounds.every(g => { const under = over(colour, alpha, g); return ratio(over(ink, share, under), under) >= want; });
  if (reads(own[0], own[1])) return { colour: own[0], alpha: own[1], moved: false };
  const colour = awayFrom(ink);
  for (let a = Math.round(own[1] * 100); a <= 70; a++) if (reads(colour, a / 100)) return { colour, alpha: a / 100, moved: true };
  return { colour, alpha: .7, moved: true };
}
/** the tint the "Review" chip lays under its own word in the address box (styles/agent-presence.css): 12 % of the accent ink, 20 % under the pointer, 26 % pressed */
export const CHIP = { rest: .12, hover: .2, pressed: .26 } as const;
/** how far the accent may move (levels of 255, its furthest channel) and still be called its own colour */
export const ACCENT_SMALL = 32;
/** Rule 1 for the ACCENT as an ink ("Needs you" beside a chat, "Review" in the address box, the unread dot, the count's plate on the Agent button): the look's own accent ink where it
 *  reads 4.5:1 on every ground of its part; otherwise raised toward that part's own ink, in fiftieths, only as far as 4.5:1 needs (the hue stays the accent's until the last steps).
 *  `tints`: shares of the ink itself laid under its own word (the "Review" chip); `tint` in the answer is what those shares are made of. */
export function accentInkFor(accent: RGB, ink: RGB, grounds: RGB[], tints: readonly number[] = [0]): { colour: RGB; tint: RGB; moved: boolean } {
  const reads = (c: RGB, tint: RGB | null) => grounds.every(g => tints.every(a => ratio(c, a ? over(tint ?? c, a, g) : g) >= WORDS + .05));   // a little to spare: the answer is written as a hex, and the tint as whole levels
  if (reads(accent, null)) return { colour: accent, tint: accent, moved: false };
  // Two ways to make it read: raise it on a tint of itself, or lay the tint in the other colour (rule 2) and raise it only as far as it then needs. The accent keeps its own
  // look: a tint of itself as long as that costs it no more than ACCENT_SMALL levels (a move nobody sees); beyond that, whichever way moves the accent least. (Read in the real
  // app, 25 Dec: raised on its own tint first, the stock Light look's blue #2a4c9e went to a slate #262f47 on glass, while on a tint the other way it read as it was.)
  const away = awayFrom(ink), far = (c: RGB) => Math.max(...c.map((v, n) => Math.abs(v - accent[n])));
  const need = (tint: RGB | null): RGB | null => { for (let k = 0; k <= 50; k++) { const c = over(ink, k / 50, accent); if (reads(c, tint)) return c; } return null; };
  const mine = need(null), other = need(away);
  if (mine && (far(mine) <= ACCENT_SMALL || !other || far(mine) <= far(other))) return { colour: mine, tint: mine, moved: true };
  if (other) return { colour: other, tint: away, moved: true };
  return { colour: ink, tint: away, moved: true };
}
/** a mark that means something: 3:1, with a tenth to spare so rounding never decides */
export const MARKS = 3.1;
/** the look's own shares in the sidebar (components/sidebar/sidebar.css): a resting row's share of the sidebar's ink, and a sleeping tab's icon as a share of that */
export const SIDE_REST = { dark: .62, light: .76 } as const, SLEEPING_ICON = { dark: .5, light: .52 } as const;
/** "Review" as a light key (the team, 25 Dec): shares of the accent under the frame's full ink, at rest, under the pointer and pressed; weaker where the full ink needs it */
export const KEY = { rest: .06, hover: .09, pressed: .12 } as const;
/** "Review" in the address box: its word, what its plate is made of, and how strong the plate is in its three states.
 *  On a LIGHT toolbar:
 *  own:    the accent on a tint of itself at 12 / 20 / 26 %, the look's own, wherever the word reads 4.5:1 so;
 *  raised: the same, the accent raised no further than ACCENT_SMALL levels;
 *  other:  the plate laid in white under the dark accent (a lighter plate: it still looks like a key), whichever of the two moves the accent least.
 *  On a DARK toolbar, always:
 *  key:    the word takes the frame's full ink and the plate is a light tint of the accent, at KEY's shares or as far under them as the full ink needs. A plate the
 *          other way was darker than the box, a hole (seen in the app, 25 Dec). And the accent on its own 12 / 20 / 26 % tint, which the sums let stand on the opaque dark
 *          looks, fell to 4.35:1 under the pointer and 3.83 pressed in stock Dark on Matte (seen in the app, 25 Dec): the page's own colour lies as a light over the top
 *          of the frame there ("Site color"), which no sum of the frame's colours sees. The site light's own gate keeps the frame's full ink readable in it, not an
 *          accent on a tint; so on a dark toolbar the word is the full ink in every look. */
export function chipFor(accent: RGB, ink: RGB, grounds: RGB[]): { word: RGB; tint: RGB; shares: [number, number, number]; way: 'own' | 'raised' | 'other' | 'key' } {
  const own: [number, number, number] = [CHIP.rest, CHIP.hover, CHIP.pressed];
  const reads = (word: RGB, tint: RGB, shares: readonly number[]) => grounds.every(g => shares.every(share => ratio(word, over(tint, share, g)) >= WORDS + .05));
  if (lum(ink) <= .18) {
    if (reads(accent, accent, own)) return { word: accent, tint: accent, shares: own, way: 'own' };
    const far = (c: RGB) => Math.max(...c.map((v, n) => Math.abs(v - accent[n])));
    const raise = (tintOf: (c: RGB) => RGB): RGB | null => { for (let k = 0; k <= 50; k++) { const c = over(ink, k / 50, accent); if (reads(c, tintOf(c), own)) return c; } return null; };
    const mine = raise(c => c);
    if (mine && far(mine) <= ACCENT_SMALL) return { word: mine, tint: mine, shares: own, way: 'raised' };
    const away = awayFrom(ink), other = raise(() => away); if (mine && (!other || far(mine) <= far(other))) return { word: mine, tint: mine, shares: own, way: 'raised' }; if (other) return { word: other, tint: away, shares: own, way: 'other' };
  }
  for (let k = 20; k >= 0; k--) { const shares = [KEY.rest, KEY.hover, KEY.pressed].map(share => +(share * k / 20).toFixed(3)) as [number, number, number]; if (reads(ink, accent, shares)) return { word: ink, tint: accent, shares, way: 'key' }; }
  return { word: ink, tint: accent, shares: [0, 0, 0], way: 'key' };
}
/** The plate of the tab where the agent needs you (styles/tab-glow.css) on a DARK frame, as one colour with a strength of its own, so it takes the frame through.
 *  It was one opaque colour (--chrome-accent-soft). Beside a frame of glass the frame came up to it over a bright desktop (1.01 to 1.29:1), and wherever the accent has the
 *  frame's own hue (your own colours, the themes) it could not be told from the OPEN row beside it (1.00 to 1.11:1, on Matte and Glossy too).
 *  The plate is laid at a strength `alpha` in a colour chosen so that on the frame's own colour it is the look's own plate, or that plate moved toward the accent by `toward`
 *  where the look's own stands nearer the open row than PLATE.open. Of all strengths and moves that (1) let the frame's full ink read on it over EVERY ground and (2) keep it
 *  the lighter of the two, PLATE.open from the open row, over every ground of the frame's own material, the one nearest the look's own plate is taken, and of those the most
 *  see-through. `seen`: the grounds of the frame's own material (a dark frame has dark glass on a working Mac, in Light too); `grounds`: every ground the ink has to read on
 *  (the light material under a dark frame as well: the state the window is in when the Mac's effect did not take).
 *  `open`: what the open row lays on the frame (its colour and share). `off`: how far the result lies from the look's own plate on the frame's own colour, in levels. */
export function plateOver(accent: RGB, soft: RGB, frame: RGB, ink: RGB, grounds: RGB[], seen: RGB[], open: [RGB, number]): { colour: RGB; alpha: number; toward: number; off: number; stands: boolean } {
  const under = (g: RGB) => over(open[0], open[1], g), inGamut = (c: RGB) => c.every(v => v >= -.5 && v <= 255.5);
  const made = (alpha: number, toward: number) => { const target = over(accent, toward, soft), colour = target.map((v, n) => frame[n] + (v - frame[n]) / alpha) as RGB; return { colour, target }; };
  const reads = (c: RGB, a: number) => grounds.every(g => ratio(ink, over(c, a, g)) >= WORDS + .05);
  const stands = (c: RGB, a: number) => seen.every(g => { const p = over(c, a, g), o = under(g); return lum(p) > lum(o) && ratio(p, o) >= PLATE.open; });
  let best: { colour: RGB; alpha: number; toward: number; apart: number } | null = null;
  for (let k = 0; k <= 30; k++) { const toward = k / 50;
    for (let n = 6; n <= 19; n++) { const alpha = n / 20, { colour } = made(alpha, toward); if (!inGamut(colour) || !reads(colour, alpha)) continue;
      if (stands(colour, alpha)) return { colour, alpha, toward, off: Math.max(...over(colour, alpha, frame).map((v, m) => Math.abs(v - soft[m]))), stands: true };
      // no strength and move does both: keep the one that stands furthest from the open row while the ink reads
      const apart = Math.min(...seen.map(g => { const p = over(colour, alpha, g), o = under(g); return lum(p) > lum(o) ? ratio(p, o) : 1 / ratio(p, o); })); if (!best || apart > best.apart) best = { colour, alpha, toward, apart }; } }
  const kept = best ?? { colour: soft, alpha: 1, toward: 0, apart: 0 };
  return { colour: kept.colour, alpha: kept.alpha, toward: kept.toward, off: Math.max(...over(kept.colour, kept.alpha, frame).map((v, m) => Math.abs(v - soft[m]))), stands: false };
}
/** THE PLATE ON THE OPEN TAB along the top. There it does not lie on the frame it was reckoned for but on the open tab's own surface, which is lighter: read in the app
 *  (25 Dec) the open tab's name stood 4.41:1 on the two together in stock Dark on Glass at 40 %. The same plate, only as weak as the frame's full ink needs to read on the
 *  two together over every ground of the frame's own material, and never under a quarter of itself (the open tab that needs you still shows it). Returns its strength there;
 *  the plate's own where the ink reads as it is. */
export function plateOnOpen(colour: RGB, alpha: number, ink: RGB, seen: RGB[], open: [RGB, number]): number {
  for (let n = 20; n > 5; n--) { const a = +(alpha * n / 20).toFixed(3); if (seen.every(g => ratio(ink, over(colour, a, over(open[0], open[1], g))) >= WORDS + .05)) return a; }
  return +(alpha / 4).toFixed(3);
}
/** The accent as a MARK on the frame (a dot): the look's own where it stands MARKS from every ground, raised toward the frame's ink where not. */
export function accentMarkFor(accent: RGB, ink: RGB, grounds: RGB[]): RGB {
  for (let k = 0; k <= 50; k++) { const c = over(ink, k / 50, accent); if (grounds.every(g => ratio(c, g) >= MARKS)) return c; }
  return ink;
}
const toHex = (c: RGB) => '#' + c.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
const css = (c: RGB, a: number) => `rgb(${c.map(Math.round).join(' ')} / ${a})`;
/** how far a row's plate has to stand from the frame beside it, so the open row can be told: 1.2:1 in its own colour, 1.25:1 when it has to lie the other way; a row under the pointer 1.08:1 */
export const PLATE = { open: 1.2, away: 1.25, hover: 1.08 } as const;
/** The sidebar's plates for one look (rule 2). The look's own (the step colour toward the ink at .05 / .08 / .12) wherever the full ink reads on the open one. Where it does not:
 *  the same colour, only as weak as the full ink needs, as long as the open row still stands PLATE.open from the frame; and only where that cannot be had, the other colour, as
 *  strong as PLATE.away needs on every ground (a row under the pointer PLATE.hover, a pressed one between the two). */
export function sidePlates(ink: RGB, grounds: RGB[]): { colour: RGB; open: number; hover: number; pressed: number; moved: '' | 'weaker' | 'away' } {
  const toward = lum(ink) > .18 ? WHITE : BLACK;
  const reads = (c: RGB, a: number) => grounds.every(g => ratio(ink, over(c, a, g)) >= WORDS), stands = (c: RGB, a: number, want: number) => grounds.every(g => ratio(over(c, a, g), g) >= want);
  if (reads(toward, STEPS.open)) return { colour: toward, ...STEPS, moved: '' };
  let open = STEPS.open; while (open > 0 && !reads(toward, open)) open = Math.round((open - .005) * 1000) / 1000;
  if (open > 0 && stands(toward, open, PLATE.open)) { const k = open / STEPS.open; return { colour: toward, open, hover: +(STEPS.hover * k).toFixed(3), pressed: +(STEPS.pressed * k).toFixed(3), moved: 'weaker' }; }
  const colour = awayFrom(ink), least = (want: number, from: number) => { for (let a = Math.round(from * 100); a <= 60; a++) if (stands(colour, a / 100, want)) return a / 100; return .6; };
  const far = least(PLATE.away, STEPS.open), near = least(PLATE.hover, STEPS.hover);
  return { colour, open: far, hover: near, pressed: +((far + near) / 2).toFixed(3), moved: 'away' };
}
export function frameInkFloors(t: Record<string, string>, dark: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  const sideInk = triple(t['--sidebar-ink-rgb']), barInk = triple(t['--toolbar-ink-rgb']);
  if (sideInk) {
    const grounds = frameGrounds(t, dark, 'side'), plate = sidePlates(sideInk, grounds);
    out['--side-step-rgb'] = plate.colour.join(' '); out['--side-open'] = String(plate.open); out['--side-hover'] = String(plate.hover); out['--side-pressed'] = String(plate.pressed);
    // a row under the pointer, a pressed one and the open one wear the full ink; the quiet shares stand on the frame itself
    out['--side-ink-floor'] = String(inkFloor(sideInk, grounds));
    // the accent as an ink in the sidebar: on the frame, and on a row's plates (a chat's row under the pointer or open)
    const accent = /^#[\da-f]{6}$/i.test(t['--chrome-accent-ink'] ?? '') ? hex(t['--chrome-accent-ink']) : null;
    if (accent) out['--side-accent-ink'] = toHex(accentInkFor(accent, sideInk, [...grounds, ...grounds.flatMap(g => [over(plate.colour, plate.hover, g), over(plate.colour, plate.open, g)])]).colour);
    // a mark on the sidebar: the least share of its ink that stands MARKS from the frame; a sleeping tab's icon (the resting row's ink at an opacity) never under it
    const tone = lum(sideInk) > .18 ? 'dark' : 'light', markFloor = inkFloor(sideInk, grounds, 0, sideInk, MARKS), rest = Math.max(SIDE_REST[tone], Number(out['--side-ink-floor']));
    out['--side-mark-floor'] = String(markFloor); out['--side-sleeping-icon'] = String(Math.min(1, Math.max(SLEEPING_ICON[tone], Math.ceil(markFloor / rest * 100) / 100)));
    const mark = /^#[\da-f]{6}$/i.test(t['--chrome-accent'] ?? '') ? hex(t['--chrome-accent']) : null, soft = /^#[\da-f]{6}$/i.test(t['--chrome-accent-soft'] ?? '') ? hex(t['--chrome-accent-soft']) : null, frame = triple(t['--sidebar-rgb']);
    if (mark) out['--side-accent-mark'] = toHex(accentMarkFor(mark, sideInk, grounds));
    // the needs-you plate on a dark frame: the open row's plate with a share of the accent on top (a light frame keeps the look's own, a wash of white)
    if (mark && soft && frame && tone === 'dark') { const seen = frameGrounds(t, true, 'side'), p = plateOver(mark, soft, frame, sideInk, [...grounds, ...seen], seen, [plate.colour, plate.open]); out['--side-accent-plate'] = css(p.colour, p.alpha); }
  }
  if (barInk) {
    const grounds = frameGrounds(t, dark, 'bar'); out['--bar-ink-floor'] = String(inkFloor(barInk, grounds.slice(0, grounds.length / 2)));
    const toward = lum(barInk) > .18 ? WHITE : BLACK;
    const fields: RGB[][] = [];
    for (const [name, alpha] of [['--bar-field', FIELD.rest], ['--bar-field-hover', FIELD.hover], ['--bar-field-focus', FIELD.focus]] as const) { const f = fillAway(barInk, grounds, [toward, alpha], BOX_QUIET); out[name] = css(f.colour, f.alpha); fields.push(grounds.map(g => over(f.colour, f.alpha, g))); }
    // the accent as an ink on the toolbar: on the bar itself (the count's plate beside the Agent button stands there) and in the address box, where "Review" lays a tint of itself under its word
    const accent = /^#[\da-f]{6}$/i.test(t['--chrome-accent-ink'] ?? '') ? hex(t['--chrome-accent-ink']) : null;
    if (accent) { const on = [...fields[0], ...fields[1]]; out['--bar-accent-ink'] = toHex(accentInkFor(accent, barInk, on, [CHIP.rest, CHIP.hover, CHIP.pressed]).colour);   // as in build 37, to the digit: the count's plate and the lights wear it
      const chip = chipFor(accent, barInk, on); out['--bar-chip-ink'] = toHex(chip.word); out['--bar-chip-rgb'] = chip.tint.map(Math.round).join(' '); out['--bar-chip-rest'] = String(chip.shares[0]); out['--bar-chip-hover'] = String(chip.shares[1]); out['--bar-chip-pressed'] = String(chip.shares[2]); }
    const mark = /^#[\da-f]{6}$/i.test(t['--chrome-accent'] ?? '') ? hex(t['--chrome-accent']) : null, soft = /^#[\da-f]{6}$/i.test(t['--chrome-accent-soft'] ?? '') ? hex(t['--chrome-accent-soft']) : null, frame = triple(t['--toolbar-rgb']);
    // what lies ON the bar (a tab along the top, a dot on a toolbar button) is read as the sidebar is: the frame's colour under its veil, over the desktop range
    const plain = frameGrounds(t, dark, 'bar', true);
    if (mark) out['--bar-accent-mark'] = toHex(accentMarkFor(mark, barInk, plain));
    // the Update pill (features/updates/update-pill.css): the accent's word on a tint of itself, as "Review" is, but ON the bar, not in the box. Its old ink, the accent on
    // a 13 % tint, read 3.9:1 in Dark and 3.5:1 in Light on a new profile's frame (colours from the New Tab picture), seen in trial 39 (25 Dec). The same chip, reckoned on
    // every ground of the bar itself (the grounds its own words are floored on, not the open tab's); a look with a colour of the person's own under the toolbar keeps its own rule (--toolbar-pill-ink, --sidebar-pill-ink)
    if (accent) { const pill = chipFor(accent, barInk, grounds.slice(0, grounds.length / 2)); out['--bar-pill-ink'] = toHex(pill.word); out['--bar-pill-rgb'] = pill.tint.map(Math.round).join(' '); out['--bar-pill-rest'] = String(pill.shares[0]); out['--bar-pill-hover'] = String(pill.shares[1]); out['--bar-pill-pressed'] = String(pill.shares[2]); }
    // along the top the open tab's plate is its surface (TAB_SURFACE)
    if (mark && soft && frame && lum(barInk) > .18) { const seen = frameGrounds(t, true, 'bar', true), p = plateOver(mark, soft, frame, barInk, [...plain, ...seen], seen, [WHITE, TAB_SURFACE.dark]); out['--bar-accent-plate'] = css(p.colour, p.alpha);
      // on the open tab the plate lies on the tab's own surface: weaker there, where the ink needs it (no token where it reads as it is)
      const drawn = p.colour.map(Math.round) as RGB, onOpen = plateOnOpen(drawn, p.alpha, barInk, seen, [WHITE, TAB_SURFACE.dark]); if (onOpen < p.alpha) out['--bar-accent-plate-open'] = css(drawn, onOpen); }
  }
  return out;
}
