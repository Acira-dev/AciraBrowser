// SPDX-License-Identifier: AGPL-3.0-only
// EVERY WORD READABLE IN EVERY LOOK (Beta 15), the side chat: its quiet inks, its main ink and the words of one meaning, held for the look that is on. Beside a page the pane is see-through and the
// window's own frame is what its words stand on (PaneCover.tsx), so a pale or a mid-tone frame, or a thin glass over a bright desktop, left the quiet lines under 4.5:1 while the main words read.
//  - Every ink starts where it is drawn and moves ONLY as far as this look needs: 4.5:1 over both ends of what the window's glass shows (ui/semanticColors.ts acrylicRange), on every colour
//    of the person's field, on the ground itself and on the plate a row wears under the pointer; 3:1 with plain white behind a dark window and plain black behind a light one, harsher than any desktop.
//  - The grounds are the frame's, never changed here: the chat and the sidebar stay one surface. Full screen and the agent's own pages stand on the pages' ground and wear the pages' ink (tokens.ts).
// tests/readable-chat.test.ts holds it for every look; worn by the panel's ui/tokens.ts, which is given a theme's own light by ui/ground/Ground.tsx.
import type { themeTokens } from './theme'
import { frameColours, frameMaterialOf } from '../runtime/ownColours'
import { compositeColor, contrast, mix, rgb } from './colorMath'
import { diagStops, frameStop, glassStop } from './frameField'

type Settings = Parameters<typeof themeTokens>[0]
type Tokens = Record<string, string | undefined>
export interface Back { color: string; min: number }
const RANGE = { dark: ['#161616', '#6e6e6e', '#80a719'], light: ['#7a7a7a', '#f6f6f6'] } as const, // with the brightest place of the desktop picture every look is checked over: a coloured light adds up with a coloured frame
  RAW = { dark: '#ffffff', light: '#000000' } as const
const hexOf = (triple: string) => '#' + triple.trim().split(/\s+/).map(v => Math.min(255, Number(v)).toString(16).padStart(2, '0')).join('')

/** What the see-through pane shows: the frame's colours at the veil's two ends over what the glass shows, and the frame itself (the pane's cover, less transparency, Matte and Glossy). `dark` is the window's look. */
export function paneBacks(settings: Settings, tokens: Tokens, dark: boolean): Back[] {
  const own = settings as unknown as Parameters<typeof frameColours>[0], colours = settings.windowFinish ? [] : frameColours(own), material = frameMaterialOf(own), mode = dark ? 'dark' : 'light'
  const base = hexOf(String(tokens['--sidebar-rgb'] ?? tokens['--chrome-rgb'] ?? (dark ? '18 19 24' : '244 244 246')))
  let stops = colours.length >= 2 ? diagStops(colours, dark, material === 'glass' ? glassStop : frameStop).map(s => s.color) : [base]
  if (material === 'glossy' && colours.length) stops = [...stops, ...stops.map(c => mix('#ffffff', c, dark ? .07 : .42))] // the shine
  const solid: Back[] = stops.map(color => ({ color, min: 4.5 })), veils = ['--chrome-veil-top', '--chrome-veil-bottom'].map(k => Number(tokens[k] ?? 1))
  if (settings.reducedTransparency || veils.every(v => v >= 1)) return solid
  const over = (color: string, a: number, back: string) => compositeColor(`rgb(${rgb(color).join(' ')} / ${a})`, back)
  return [...solid, ...stops.flatMap(color => veils.flatMap(a => [...RANGE[mode].map(back => ({ color: over(color, a, back), min: 4.5 })), { color: over(color, a, RAW[mode]), min: 3 }]))]
}

/** A theme's own light as the panel draws it (linear rgb, three numbers a point): only its ends can be the hardest, in brightness and in each colour. */
export function lightBacks(field: ArrayLike<number>): Back[] {
  const n = Math.floor(field.length / 3), enc = (l: number) => Math.round(Math.min(255, Math.max(0, (l <= .0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - .055) * 255)))
  const measures = [(i: number) => .2126 * field[i * 3]! + .7152 * field[i * 3 + 1]! + .0722 * field[i * 3 + 2]!, ...[0, 1, 2].map(c => (i: number) => field[i * 3 + c]!)], ends = new Set<number>()
  for (const of of measures) { let lo = 0, hi = 0; for (let i = 1; i < n; i++) { if (of(i) < of(lo)) lo = i; if (of(i) > of(hi)) hi = i } ends.add(lo).add(hi) }
  return n ? [...ends].map(i => ({ color: hexOf([0, 1, 2].map(c => enc(field[i * 3 + c]!)).join(' ')), min: 4.5 })) : []
}

/** The plates a word can lie on over the pane (features/agent-ui/parts.css): a quiet one: nothing, a row under the pointer, pressed; a mark on such a row, or a row of a card; a main one: the person's own message, a quiet key on a card. */
const PLATES = {
  dark: { quiet: [[], ['rgb(255 255 255 / .08)']], stacked: [['rgb(255 255 255 / .08)', 'rgb(255 255 255 / .06)']], twice: [['rgb(255 255 255 / .08)', 'rgb(255 255 255 / .08)']], main: [[], ['rgb(255 255 255 / .125)'], ['rgb(255 255 255 / .08)', 'rgb(255 255 255 / .125)'], ['rgb(255 255 255 / .08)', 'rgb(255 255 255 / .08)', 'rgb(255 255 255 / .04)']] },
  light: { quiet: [[], ['rgb(20 24 40 / .05)'], ['rgb(20 24 40 / .08)']], stacked: [['rgb(20 24 40 / .05)', 'rgb(20 24 40 / .06)']], twice: [['rgb(20 24 40 / .05)', 'rgb(20 24 40 / .05)']], main: [[], ['rgb(20 24 40 / .08)']] },
} as const
/** The dark look's plates once they are laid thinner (--sx-soft, --sx-soft2, --sx-box below): the person's own message, a row, a choice on a card under the pointer. */
const THIN = [['rgb(255 255 255 / .08)'], ['rgb(255 255 255 / .045)'], ['rgb(255 255 255 / .045)', 'rgb(255 255 255 / .08)']] as const
/** Where the panel's inks stand when nothing asks for more: the quietest share of the ink (premium/design.css --text-3), and the main ink (parts.css --au-1). */
const QUIET = { dark: .68, light: .7 } as const, FIRM = { dark: .82, light: .8 } as const, // FIRM: the second ink as a share of the ink (parts.css --au-2); one held ink stands for both, so it is never under it
  SECOND = .74, // --text-2 outside the conversation
  MAIN = { dark: 'rgb(243 244 246)', light: 'rgb(22 23 27)' } as const, END = { dark: '#ffffff', light: '#0b0c0f' } as const
const MEANINGS = ['--danger', '--warning', '--success', '--link', '--sx-danger-ink'] as const
const DANGER_KEY = { dark: '#ff8f85', light: '#c42b1c' } as const // styles/buttons.css --btn-danger-ink, which .app itself declares: held there through --sx-danger-ink, as --btn-quiet-ink is through --sx-btn-quiet (a value on the root never reaches it)

/** The key that deletes, in dark: the main ink on a red plate (parts.css --au-del at 32 %). The drawn red, and the deeper one of the browser's own delete keys (styles/buttons.css --btn-danger-base) for the looks where white words would not read on the drawn one. */
const DELETE = { drawn: '#ff8f85', deep: '#d93a30', share: .32 } as const

/** The inks that read on `backs` in the pane's look (`dark`: its words are light). Only what has to move is answered, and never to a weaker ink than the one that was drawn. */
export function heldInks(backs: Back[], tokens: Tokens, dark: boolean, lamps = false): Record<string, string> {
  const mode = dark ? 'dark' : 'light', out: Record<string, string> = {}; let ink = String(tokens['--ink'] ?? (dark ? '237 237 239' : '22 24 28')).trim()
  // the raw white and black are asked for the bare pane alone: held on every plate too, the quiet words of an ordinary dark window would be as bright as its main ones
  const laid = (plates: readonly (readonly string[])[]) => backs.flatMap(b => plates.filter(list => b.min >= 4.5 || !list.length).map(list => ({ color: list.reduce((under, p) => compositeColor(p, under), b.color), min: b.min })))
  const reads = (word: string, on: Back[], spare = 1.02) => on.every(b => contrast(compositeColor(word, b.color), b.color) >= b.min * spare)
  const quietOn = laid(PLATES[mode].quiet), stackedOn = laid(PLATES[mode].stacked), share = (a: number) => `rgb(${ink} / ${+a.toFixed(2)})`, least = () => { let a: number = QUIET[mode]; while (a < 1 && !reads(share(a), out['--ink'] ? [...quietOn, ...stackedOn] : quietOn)) a = Math.min(1, a + .02); return a }
  let a = least()
  // a mid-tone frame (Deep Blue in Light): the panel's whole ink is not enough, so the ink itself goes to its end, and a row's plate, a step lighter than the ground, is laid thinner under it
  if (a > .8 && !reads(share(1), stackedOn)) { ink = dark ? '255 255 255' : '0 0 0'; Object.assign(out, { '--ink': ink, '--text': END[mode], '--text-primary': END[mode], '--text-1': END[mode], '--sx-soft': '.045', '--sx-soft2': '.08', '--sx-key': '.08', '--sx-box': '4.5%' }); a = least() }
  // the thinnest dark glass (Window opacity under 54 %): white itself is short on the thinned plates over a bright desktop, so there a plate is a step away from the ink, darker, as the address box's is (readableFloor.ts fillAway)
  if (dark && out['--sx-soft'] && !reads(END.dark, laid(THIN).filter(b => b.min >= 4.5), 1)) Object.assign(out, { '--sx-step': '0 0 0', '--sx-soft': '.1', '--sx-soft2': '.16', '--sx-key': '.16' })
  // under a theme's lamps (`lamps`) the second ink stood a step above the quietest one that read there: never weaker than that
  if (lamps) { let bare = .58; while (bare < 1 && !reads(share(bare), backs)) bare += .01; if (bare > .58) a = Math.max(a, Math.min(1, bare + .1)) }
  if (a > QUIET[mode]) { a = Math.max(a, FIRM[mode]); out['--sx-quiet'] = share(a); out['--sx-a'] = `${+a.toFixed(2)}` } // --sx-a: the same as a number, for an ink between the quiet one and the main one: never under it
  // the tokens outside the conversation (the top line, menus, sheets) are quieter still (.64 and .58 of the ink: 4.4:1 in a hint on an ordinary dark glass): never under the conversation's own quietest
  for (const key of ['--text-2', '--text-3', '--text-secondary', '--text-placeholder', '--sx-btn-quiet']) out[key] = share(key === '--text-2' ? Math.max(a, SECOND) : a)
  // a quiet word on a plate that lies on another one (the saved file's tile on its card): the same ink, a step firmer where the two plates ask for it
  const twice = laid(PLATES[mode].twice); let firm = a; while (firm < 1 && !reads(share(firm), twice)) firm = Math.min(1, firm + .02)
  if (firm > a || out['--sx-quiet']) out['--sx-firm'] = reads(share(firm), twice) ? share(firm) : END[mode]
  // the words of an answer (premium/design.css --text-1, .92 of the ink), in a table's row and on a piece of code too
  const text = Math.max(.92, a); if (!reads(share(text), quietOn)) out['--sx-text'] = reads(share(1), quietOn) ? share(1) : END[mode]
  const mainOn = laid(PLATES[mode].main); if (!reads(MAIN[mode], mainOn)) out['--sx-ink'] = END[mode]
  // a word of one meaning keeps its colour: held over what a window really shows; over the raw ends no red reads, only a near white would
  const meaningOn = quietOn.filter(b => b.min >= 4.5)
  for (const key of MEANINGS) {
    const seed = key === '--sx-danger-ink' ? DANGER_KEY[mode] : tokens[key]; if (!seed || !/^#[0-9a-f]{6}$/i.test(seed)) continue
    let step = 0; while (step < 1 && !reads(mix(END[mode], seed, step), meaningOn)) step = Math.min(1, step + .05)
    if (step) out[key] = mix(END[mode], seed, step)
  }
  // the plate under the words of a key that deletes, on the pane and on a card: never mixed from the held word above, which goes white on thin dark glass (white words on a white plate, 3:1)
  if (dark) { const word = out['--sx-ink'] ?? MAIN.dark, on = laid([[], [`rgb(${out['--sx-step'] ?? '255 255 255'} / ${out['--sx-soft'] ?? '.08'})`]]).filter(b => b.min >= 4.5)
    if (!reads(word, on.map(b => ({ ...b, color: compositeColor(`rgb(${rgb(DELETE.drawn).join(' ')} / ${DELETE.share})`, b.color) })), 1.01)) out['--sx-del'] = DELETE.deep }
  // the accent as a sign (the tick of a connection that works): an icon's 3:1
  const accent = String(tokens['--accent'] ?? ''), sign = (c: string) => meaningOn.every(b => contrast(c, b.color) >= 3.05)
  if (/^#[0-9a-f]{6}$/i.test(accent) && !sign(accent)) { let step = 0; while (step < 1 && !sign(mix(END[mode], accent, step))) step = Math.min(1, step + .05); out['--sx-accent'] = mix(END[mode], accent, step) }
  return out
}
