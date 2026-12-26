// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// The agent's look (the founder's design of 21 Dec 2026): what must stay true of its one shared sheet, src/features/agent-ui/parts.css, and of the pure pieces beside it.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { signMoves, signValue, type SignState } from '@browser/features/agent-ui/signShapes'
import { strengthsOf } from '@browser/features/agent-ui/strengths'
import { boxOver, densityFor, lum, mix, quietOn, TINT, tintOver, type Rgb } from './ground/glassMath'
import { glassOf } from './tokens'

const at = (f: string) => readFileSync(path.resolve(__dirname, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const css = at('../../../../src/features/agent-ui/parts.css'), look = at('look.css')

describe('the shared pieces (parts.css)', () => {
  it('at most two live blurs (the box, an open menu of the top line or the rail of chats), from the three glass tokens; nothing else blurs or glows', () => {
    const blurs = [...css.matchAll(/([^{}]*)\{[^{}]*[^-]backdrop-filter: (?!none)[^{}]*\}/g)].map(m => m[1]!.trim())
    expect(blurs.length).toBeGreaterThan(0)
    for (const s of blurs) expect(s).toMatch(/\[data-glass\] (\.au-box|:is\(\.au-top\.au-top, \.ap-chatcol\))$/) // the box, and one more: a menu of the top line, or in full screen the rail of chats
    for (const s of blurs) expect(css).toMatch(new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{ background: var\\(--au-glass\\); -webkit-backdrop-filter: var\\(--au-glass-filter\\); backdrop-filter: var\\(--au-glass-filter\\); --au-rim: var\\(--au-glass-rim\\)'))
    expect(css).toMatch(/\.au:not\(\.au \.au\):not\(\[data-glass\]\) \{ --au-glass: var\(--au-box\); --au-glass-filter: none; --au-glass-rim: var\(--au-rim\); \}/) // without data-glass the tokens are the solid box (an outermost .au that wears data-glass itself, the New Tab box or the Settings page, takes the glass tokens: this rule must not outweigh them)
    // SOFT GLASS (the founder, 22 Dec 2026): the soft tint and a blur; no shadow, no rim, on the box and every card it turns into
    expect(css).toMatch(/--au-glass: rgb\(0 0 0 \/ \.16\);/) // dark: a smoke that deepens what is behind (4.5:1 over a bright desktop)
    expect(css).toMatch(/--au-glass: rgb\(255 255 255 \/ \.22\);/) // light: a lift
    expect(css).toMatch(/--au-glass-filter: blur\(30px\) saturate\(1\.5\)/)
    expect(css).toMatch(/--au-glass-rim: 0 0 0 0 transparent;/)
    expect(css).toMatch(/\.au\[data-glass\] \.au-box \{[^}]*box-shadow: var\(--au-glass-rim\); \}/)
    expect(css).toMatch(/\.au\[data-glass\] \.au-box :is\(\.ac, \.ap-recchoice\) \{ background: none; box-shadow: none; \}/)
    expect(css).toMatch(/html\[data-chats-column='open'\] \.app\.au\[data-glass\] \.au-top\.au-top \{[^}]*backdrop-filter: none/) // with the rail there a menu is solid: never a third
    // the panel's look sheet sets no filter and no backdrop filter of its own. (It may say what the glass's own token is over a theme's drawn field in light: THE LIGHT GLASS ON A DRAWN FIELD, below;
    // the old pattern read that token's name as a filter. A row's menu takes its blur through the floating material's token, chats.css.)
    expect(look).not.toMatch(/(?:^|[;{\s])filter:\s*blur|backdrop-filter:(?!\s*none)/)
    expect(look.match(/--au-glass-filter:[^;]*/g)).toEqual(['--au-glass-filter: blur(30px) saturate(1.5)'])
    expect(css).not.toMatch(/text-shadow|(^|[;{ ])filter:/)
  })
  it('nothing moves by itself: no keyframe animation, no endless one', () => {
    expect(css).not.toMatch(/@keyframes|infinite/)
    expect(look).not.toMatch(/@keyframes|infinite/)
  })
  it('the slower Premium speed never makes the box slower, and reduced motion takes every movement away', () => {
    expect(css).toMatch(/--au-pace: min\(var\(--motion-scale, 1\), 1\)/)
    // every piece that has a transition is named in both rules (never `*`: tests/costly-selectors.test.mjs)
    const moving = [...css.matchAll(/(?:^|\n)([^{}\n]*)\{[^{}]*[^-]transition: (?!none)/g)].flatMap(m => m[1]!.split(',')).map(x => x.trim().split(' ').pop()!.replace(/\[[^\]]*\]/g, ''))
    expect(moving.length).toBeGreaterThan(8)
    const off = [/prefers-reduced-motion: reduce\) \{([^{]*)\{ transition: none !important; animation: none/, /\n(\.app\[data-reduced-motion='true'\][^{]*)\{ transition: none !important; animation: none/].map(r => r.exec(css)![1]!.split(',').map(x => x.trim().split(' ').pop()))
    for (const m of moving) for (const list of off) expect(list, m).toContain(m)
  })
  it('flat (the co-founder\'s notes, 22 Dec): no key has an edge, a top line or a moving press; pressed is a stronger fill; more contrast gives the box a rim that is seen', () => {
    expect(css).not.toMatch(/0 [23]px 0 (1px )?var\(--au-(key|main)-edge\)|translateY\(3px\)/)
    expect(css).toMatch(/\.app \.au-key\.au-key:is\(:active, \[aria-busy='true'\]\):not\(\[data-kind='main'\]\) \{ background: color-mix/)
    expect(css).toMatch(/--au-rim: 0 0 0 0 transparent;/)
    expect(css).toMatch(/\.au-switch \{[^}]*width: 28px; height: 16px; border-radius: 8px;/)
    expect(css).toMatch(/prefers-contrast: more\) \{ \.au\.au \{[^}]*--au-rim: inset 0 0 0 1px rgb\(var\(--ink\) \/ \.6\)/)
  })
})

describe('glass follows the person\'s material (glassOf)', () => {
  it('every look is glass (22 Dec 2026); only less transparency or more contrast makes the same shapes solid', () => {
    for (const s of [{}, { colorPreset: 'Own', frameMaterial: 'glass' }, { colorPreset: 'Own', frameMaterial: 'matte' }, { colorPreset: 'Own', frameMaterial: 'glossy' }, { template: 'neon-coast' }]) expect(glassOf(s as never), JSON.stringify(s)).toBe(true)
    for (const s of [{ reducedTransparency: true }, { highContrast: true }]) expect(glassOf(s as never), JSON.stringify(s)).toBe(false)
  })
})

describe('the colour of the page behind words (glassMath)', () => {
  const picture = (...c: Rgb[]) => Uint8ClampedArray.from(c.flatMap(p => [...p, 255]))
  const ALL: Rgb[] = [[0, 0, 0], [255, 255, 255], [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [90, 169, 196], [128, 128, 128]]
  it('the quietest ink keeps 4.5:1 on every page, on the ground and on the box, in both themes', () => {
    for (const dark of [true, false]) for (const c of ALL) {
      const a = densityFor(picture(c), dark), g = mix(c, (dark ? TINT.dark : TINT.light).tone, a)
      expect(quietOn(g, dark), `${dark} ${c}`).toBeGreaterThanOrEqual(4.5)
      expect(quietOn(boxOver(g, dark), dark), `box ${dark} ${c}`).toBeGreaterThanOrEqual(4.5)
    }
  })
  it('one bright spot decides for the whole picture, and a calm page keeps the drawing\'s own tint', () => {
    expect(densityFor(picture([10, 12, 16], [10, 12, 16], [255, 255, 255]), true)).toBe(densityFor(picture([255, 255, 255]), true))
    expect(densityFor(picture([10, 12, 16]), true)).toBe(TINT.dark.from)
  })
  it('the tint is laid in place, opaque, and says its mean colour', () => {
    const px = picture([200, 100, 50]), mean = tintOver(px, true, .5, () => .5)
    expect([...px]).toEqual([...mean, 255])
    expect(lum(mean)).toBeLessThan(lum([200, 100, 50]))
  })
})

describe('the sign', () => {
  const STATES: SignState[] = ['rest', 'work', 'think', 'ask', 'done', 'pause']
  it('only work and think move; every other state is the same at any time', () => {
    expect(STATES.filter(signMoves)).toEqual(['work', 'think'])
    for (const s of STATES) { const a = [], b = []; for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) { a.push(signValue(s, 0, r, c)); b.push(signValue(s, .5, r, c)) } expect(JSON.stringify(a) === JSON.stringify(b), s).toBe(!signMoves(s)) }
  })
})

describe('the strengths of an AI', () => {
  const m = (...names: string[]) => names.map(name => ({ id: name, name }))
  it('ranks only the families whose order is certain by their names', () => {
    const claude = m('Claude Opus 5.5', 'Claude Haiku 5.5', 'Claude Sonnet 5.5', 'Claude Fable 5.2')
    expect(strengthsOf(claude, claude[2], 'claude').map(s => [s.model.name, s.rank])).toEqual([['Claude Haiku 5.5', 0], ['Claude Sonnet 5.5', 1], ['Claude Opus 5.5', 2]])
    const gemini = m('Gemini 3 Pro', 'Gemini 3 Flash', 'Gemini 3 Flash-Lite')
    expect(strengthsOf(gemini, gemini[0], 'gemini').map(s => s.model.name)).toEqual(['Gemini 3 Flash-Lite', 'Gemini 3 Flash', 'Gemini 3 Pro'])
  })
  it('makes no claim about others: two or three are shown by name, more or a model outside the three has none', () => {
    const two = m('GPT 5.5', 'GPT 5.5 mini')
    expect(strengthsOf(two, two[0], 'openai').map(s => s.rank)).toEqual([undefined, undefined])
    expect(strengthsOf(m('a', 'b', 'c', 'd'), undefined, 'custom')).toEqual([])
    const claude = m('Claude Opus 5.5', 'Claude Haiku 5.5', 'Claude Sonnet 5.5', 'Claude Fable 5.2')
    expect(strengthsOf(claude, claude[3], 'claude')).toEqual([])
  })
})

describe('the premium bar (bug hunt on the joined line, 23 Dec)', () => {
  it('a text button is in the agent inks, never a link colour; the chosen strength is the flat .12 step', () => {
    expect(css).toMatch(/\.au-link \{[^}]*color: var\(--au-1\)/)
    expect(css).not.toMatch(/\.au-link \{[^}]*var\(--accent\)/)
    expect(css).toMatch(/\.au-three__thumb \{[^}]*background: var\(--au-sel\)/)
  })
  it('the waiting banner and the top-line menus stand on the floor, which takes the look tint', () => {
    expect(look).toMatch(/\.ap-needs\.au\.ac:not\(\.ap-waitnote\) \{ box-shadow: none; background: var\(--au-glass\); \}/)
    expect(css).toMatch(/--au-floor: color-mix\(in srgb, rgb\(var\(--frame-bottom-rgb, var\(--sidebar-rgb/)
  })
  it('PAY-DARK: in dark the page under a money question is dimmed into the floor and fades out; the card is the floor lifted a step, never pure black', () => {
    expect(look).toMatch(/\.app:not\(\[data-theme='light'\]\) \.ap-stage::after \{[^}]*background: var\(--au-floor\); opacity: \.74/)
    expect(look).toMatch(/\.ap-stage \{[^}]*mask: linear-gradient\(to bottom, transparent, black 72px, black 52%, transparent 88%\)/) // the one mask of every look (Light too)
    expect(look).toMatch(/\.app:not\(\[data-theme='light'\]\) \.ap-chat\[data-stage='on'\] \.au-box \{ background: linear-gradient\(rgb\(255 255 255 \/ \.07\)/)
  })
  // 25 Dec, after the audit's plates: a solid plate shows exactly what the glass it stands for shows at rest, so its numbers are the glass's own, and a change of the glass fails here until the twin follows
  it('THE SOLID TWINS: the flat tone is the soft glass worked out over its ground (veil alone where the pane is see-through, the filter too over a theme\'s drawn ground), the step is the full chat\'s box, a plate on a plate is one faint step', () => {
    const num = (re: RegExp, from = css): number => Number(re.exec(from)?.[1] ?? NaN)
    const veilDark = num(/--au-glass: rgb\(0 0 0 \/ (\.\d+)\);/), veilLight = num(/--au-glass: rgb\(255 255 255 \/ (\.\d+)\);/)
    const dim = num(/--au-glass-filter: blur\(30px\) saturate\(1\.5\) brightness\((\.\d+)\);/), lift = num(/--au-glass-filter: blur\(30px\) saturate\(1\.5\) brightness\((1\.\d+)\);/), s = 1.5
    expect([veilDark, veilLight, dim, lift]).toEqual([.16, .22, .5, 1.32])
    const plates = '.ap-rules-sheet.ap-sheet', pct = (v: number) => `${Math.round(v * 100)}%`
    // saturate(s) as the filter does it (Filter Effects: the luminance weights .213 .715 .072), without leading zeros as the sheet writes it
    const n = (v: number) => String(Math.round(Math.abs(v) * 1e4) / 1e4).replace(/^0\./, '.'), row = (r: number, g: number, b: number) => `${r < 0 ? '-' : ''}${n(r)} * r ${g < 0 ? '-' : '+'} ${n(g)} * g ${b < 0 ? '-' : '+'} ${n(b)} * b`
    const sat = [row(.213 + .787 * s, .715 - .715 * s, .072 - .072 * s), row(.213 - .213 * s, .715 + .285 * s, .072 - .072 * s), row(.213 - .213 * s, .715 - .715 * s, .072 + .928 * s)]
    expect(look).toContain(`.app.au[data-glass] ${plates} { --ap-flat: color-mix(in srgb, rgb(0 0 0 / 1) ${pct(veilDark)}, var(--ap-flat-on)); }`)
    expect(look).toContain(`.app[data-theme='light'].au[data-glass] ${plates} { --ap-flat: color-mix(in srgb, rgb(255 255 255 / 1) ${pct(veilLight)}, var(--ap-flat-on)); }`)
    expect(look).toContain(`html[data-ground="frame"] .app.au[data-glass] ${plates} { --ap-flat: color-mix(in srgb, rgb(0 0 0 / 1) ${pct(1 - dim * (1 - veilDark))}, color(from var(--ap-flat-on) srgb ${sat.map(c => `calc(${c})`).join(' ')})); }`)
    // over a drawn field in light the glass has no lift (THE LIGHT GLASS ON A DRAWN FIELD, below), so its twin has none: saturate 1.5 and the veil
    expect(look).toContain(`html[data-ground="frame"] .app[data-theme='light'].au[data-glass] ${plates} { --ap-flat: color-mix(in srgb, rgb(255 255 255 / 1) ${pct(veilLight)}, color(from var(--ap-flat-on) srgb ${sat.map(c => `calc(${c})`).join(' ')})); }`)
    expect(lift).toBe(1.32) // the lift itself stays in parts.css for the see-through pane, where it has only the chat's own words to work on
    // the full chat's box: the step it is at rest (.07 of the ink), over the page's own ground
    expect(look).toContain('#root.app .ap-app[data-surface="page"] .au-box { background: rgb(var(--ink) / .07);')
    expect(look).toContain('.app .ap-app[data-surface="page"] { --ap-step: color-mix(in srgb, rgb(var(--ink)) 7%, var(--ap-floor)); }')
    // (the step is the Rules sheet's tone in the full chat; the open box itself keeps its see-through step: THE OPEN BOX, below)
    // a plate on a plate: what it stands on (the top line's glass, the column's .05 step, the ground itself) and one faint step
    expect(look).toContain('#root.app .ap-app[data-surface="page"] .ap-chatcol { background: rgb(var(--ink) / .05);')
    // (a row's menu is no solid plate any more: A ROW'S MENU, below)
    // the step goes the way the house's plates go: lighter in dark, but darker on the thinnest dark glass (--sx-step, ui/paneInk.ts), where white words would fall under 4.5:1 on a lighter plate
    expect(look).toContain(".app { --ap-floor: var(--au-panel); --ap-raise: 4.5%; --ap-raise-ink: var(--sx-step, var(--ink)); }"); expect(look).toContain(".app[data-theme='light'] { --ap-raise: 2%; --ap-raise-ink: var(--ink); }")
    // the page's ground as the pane has it (styles.css), for what hangs outside the pane
    expect(at('styles.css')).toContain('.ap-app[data-surface="page"] { --ap-ground: var(--page-tint, var(--surface-alt, var(--surface))); }')
    expect(look).toContain('html[data-surface="page"] .app { --ap-floor: var(--page-tint, var(--surface-alt, var(--surface))); }')
    // on Glass the full chat's page paints nothing (PageGround.tsx: "on Glass the page paints nothing at all, so the window's own field and the desktop run through it"): its ground is the frame, as the clear side chat's
    expect(at('../../../../src/features/settings/look/PageGround.tsx')).toContain('on Glass the page paints nothing at all')
    expect(look).toContain('html[data-ground="clear"][data-surface="side"] .app.app { --ap-ground-mean: rgb(var(--frame-bottom-rgb, var(--sidebar-rgb, var(--chrome-rgb)))); }')
    expect(look).toContain("html[data-surface=\"page\"] .app[data-glass][data-material='glass'] { --ap-floor: rgb(var(--frame-bottom-rgb, var(--sidebar-rgb, var(--chrome-rgb)))); }")
    // the grey stays where it was: the notice, a menu beside the column, the pill; no plate of this list wears it
    expect(look).toMatch(/\.ap-toast-wrap > \.t-toast \{[^}]*background: var\(--au-glass-solid, var\(--au-solid\)\)/)
    expect(css).toContain("html[data-chats-column='open'] .app.au[data-glass] .au-top.au-top { background: var(--au-glass-solid);")
    expect(look.match(/var\(--au-glass-solid/g)?.length).toBe(1)
    for (const f of ['../features/rules/rulesSheet.css', '../chats/chats.css']) expect(at(f), f).not.toContain('--au-glass-solid')
  })
  // 25 Dec, after the pictures of the joined app (an earlier pass, four looks): one colour cannot stand for glass where the ground has several colours. The open box in the full chat was a grey or slate slab
  // on a coloured desktop and on a theme's field. It keeps the see-through step it has at rest; no word lies under it instead.
  it('THE OPEN BOX: no rule gives it a ground of its own while a sheet is open, and a thread\'s words end at its top edge, moving with it', () => {
    expect(look, 'no colour for the open box').not.toMatch(/\.ap-dock\[data-over\] \.au-box \{[^}]*background/)
    expect(look, 'no fade of that colour').not.toMatch(/\[data-surface="page"\] \.au-box \{ transition: background-color/)
    // at rest the words pass 8 px under the box's edge, seen through its glass, and fade out there (Box.tsx --au-cut); while a sheet is open they end 8 px higher, at the edge itself
    expect(at('../chat/Box.tsx')).toContain("chat.style.setProperty('--au-cut', `${others > 24 ? h + others + pad : tray ? h + pad : Math.max(0, h + pad - 8)}px`)")
    expect(look).toContain('.app .ap-app .ap-chat .ap-messages, .app .ap-app .ap-chat .ap-messages:dir(rtl) { --thread-fade: linear-gradient(to bottom, black calc(100% - var(--au-cut, 0px) - var(--au-fade, 1px)), transparent calc(100% - var(--au-cut, 0px))); }')
    expect(look).toContain('.app .ap-app .ap-chat[data-dock-over]:not([data-flying]) .ap-messages:not([data-jump]), .app .ap-app .ap-chat[data-dock-over]:not([data-flying]) .ap-messages:not([data-jump]):dir(rtl) { --thread-fade: linear-gradient(to bottom, black calc(100% - var(--au-cut, 0px) - 8px - var(--au-fade, 1px)), transparent calc(100% - var(--au-cut, 0px) - 8px)); }')
    // the cut rides with the box: while a sheet is open the chat is moved up by what the box grew (Box.tsx), and its measures stay the resting box's
    expect(at('../chat/Box.tsx')).toContain("to = open ? (w.base - h) / (chat.dataset.empty === undefined ? 1 : 2) : 0")
    // and what has no thread to ride with steps back to nothing
    expect(look).toContain('.ap-chat[data-dock-over][data-empty] .ap-chat__body { opacity: 0; }')
  })
  // 25 Dec, after the pictures of the joined app: a row's menu in one colour was slate on Neon Coast's maroon list, a full maroon plate on its violet list, a black slab on stock Glass over a coloured desktop.
  // The plates that lie on a plate or on the thread take the ground right where they lie: see-through, one faint step of the ink. What is under them is cut out at their place (ui/holeUnder.ts and its test),
  // because a blur hides nothing on a see-through page: the list's lower edge ran as a sharp line through the menu.
  it('SEE-THROUGH MENUS: a row\'s menu, the answer\'s More menu and its forms are see-through on glass with one faint step, no colour and no blur of their own; nothing in the list steps back for them', () => {
    const chats = at('../chats/chats.css')
    expect(chats).toContain('.app .ap-pop:is(.ap-chatrow-pop, .ap-pop--more, .ap-pop--form) { --ap-float-bg: var(--ap-over, var(--au-box)); --ap-float-filter: none; --ap-float-edge: var(--au-glass-rim); --ap-float-shadow: var(--au-float); }')
    // the step alone, as an alpha of the ink (4.5 % in dark, 2 % in light; black on the thinnest dark glass): what is under it is the ground, live
    expect(look).toContain('.app.au[data-glass] .ap-pop:is(.ap-chatrow-pop, .ap-pop--more, .ap-pop--form) { --ap-over-if-holed: rgb(var(--ap-raise-ink) / var(--ap-raise)); }')
    expect(look, 'see-through only with the helper\'s mark: without it the solid box').toContain('.app .ap-pop:is(.ap-chatrow-pop, .ap-pop--more, .ap-pop--form)[data-holed] { --ap-over: var(--ap-over-if-holed); }')
    // 25 Dec, the joined app at 1:1: on stock Glass that one step was no plate one could see over the bare thread. On a pane that is see-through to the desktop the More menu and its forms wear the glass's
    // own veil (what the top line's menu wears on the same ground), and a row's menu, which lies in its list and past the list's foot, the veil twice. Matte, Glossy and a drawn field keep the step.
    const through = "html:not([data-ground=\"frame\"]) .app.au[data-glass]:not([data-material='matte'], [data-material='glossy'])"
    expect(look).toContain(`${through} .ap-pop:is(.ap-pop--more, .ap-pop--form) { --ap-over-if-holed: var(--au-glass); }`)
    expect(look).toContain(`${through} .ap-pop.ap-chatrow-pop { --ap-over-if-holed: linear-gradient(var(--au-glass), var(--au-glass)), var(--au-glass); }`)
    expect(look.match(/--ap-over-if-holed:/g), 'the step, the veil, the veil twice for the menus; and the veil for a notice over a page of Settings').toHaveLength(4)
    expect(look.indexOf(`${through} .ap-pop`), 'after the step, which it replaces on those panes').toBeGreaterThan(look.indexOf('--ap-over-if-holed: rgb(var(--ap-raise-ink) / var(--ap-raise))'))
    expect(css, 'the veil is the glass\'s own').toContain('--au-glass: rgb(0 0 0 / .16);'); expect(css).toContain('--au-glass: rgb(255 255 255 / .22);')
    expect(look).toContain(".app { --ap-floor: var(--au-panel); --ap-raise: 4.5%; --ap-raise-ink: var(--sx-step, var(--ink)); }")
    // nothing of the solid plate, the blur or the stepping back is left
    for (const gone of ['--ap-raised', '--ap-over-blur', 'data-rowmenu', '.ap-chatrow:not([data-menu])']) expect(look, gone).not.toContain(gone)
    for (const gone of ['--ap-raised', '--ap-over-blur', '--au-glass-solid']) expect(chats, gone).not.toContain(gone)
    expect(chats, 'the list takes no press while a row\'s menu is open, and that is all it does for it').toContain('.app .ap-chats-pop[data-rowmenu] > .au-top__in { pointer-events: none; }')
    expect(chats.match(/\[data-rowmenu\]/g)?.length).toBe(1)
  })
  // 25 Dec, the founder: "is everything glass when Glass is on?" Two plates were still one flat colour: a menu of the top line beside the open chats column (never a third live blur) and the bar over unsaved
  // changes in Rules (the list ran on under it). Both are their own glass again, without the blur, where nothing lies under them: the menu with the helper's mark, the bar with its own strip.
  it('GLASS WITHOUT A LIVE BLUR: a menu of the top line beside the column and the unsaved bar are the glass\'s veil and its filter without blur(), only with their marks; the still filter is the whole one less its blur', () => {
    const chats = at('../chats/chats.css'), rules = at('../features/rules/rules.css'), whole = readFileSync(path.resolve(__dirname, '../../../../src/features/agent-ui/parts.css'), 'utf8')
    // the three places where the glass's filter is given, and the still one beside each
    expect(whole).toContain('--au-glass-filter: blur(30px) saturate(1.5) brightness(.5);')
    expect(whole).toContain('--au-glass-filter: blur(30px) saturate(1.5) brightness(1.32);')
    expect(look).toContain(".app.au[data-glass] { --ap-glass-still: saturate(1.5) brightness(.5); }")
    expect(look).toContain(".app[data-theme='light'].au[data-glass] { --ap-glass-still: saturate(1.5) brightness(1.32); }")
    expect(look).toContain("--au-glass-filter: blur(30px) saturate(1.5); }")
    expect(look).toContain("html[data-ground=\"frame\"] .app[data-theme='light'].au[data-glass] { --ap-glass-still: saturate(1.5); }")
    for (const still of look.match(/--ap-glass-still:[^;]*/g) ?? []) expect(still, 'never a blur in it').not.toMatch(/blur/)
    expect(look.match(/--ap-glass-still:/g)).toHaveLength(3)
    // the menu of the top line: the token the helper reads, and the glass only with the helper's mark; the browser's solid plate stays where there is no mark
    expect(chats).toContain("html[data-chats-column='open'] .app.au[data-glass] .au-top.au-top { --ap-over-if-holed: var(--au-glass); }")
    expect(chats).toContain("html[data-chats-column='open'] .app.au[data-glass] .au-top.au-top[data-holed] { --au-glass-filter: var(--ap-glass-still); background: var(--au-glass); -webkit-backdrop-filter: var(--au-glass-filter); backdrop-filter: var(--au-glass-filter); }")
    expect(css).toContain("html[data-chats-column='open'] .app.au[data-glass] .au-top.au-top { background: var(--au-glass-solid); -webkit-backdrop-filter: none; backdrop-filter: none; }")
    // the bar: solid by itself; the list ends above it and it is glass only while its own mark is on <html>
    expect(rules).toMatch(/\.rl-unsaved-bar \{[^}]*background: var\(--au-glass-solid, var\(--au-solid, var\(--raised\)\)\);/)
    expect(rules, 'the page\'s list ends above the bar (a notice has no strip: the list is cut in its shape, ui/holeUnder.ts); the 12 px of the fade grow with the room').toContain('html[data-rl-bar] .app .ap-settings--embedded .bs-main { --ap-page-foot: var(--rl-bar-room, 0px); -webkit-mask-image: linear-gradient(to bottom, black calc(100% - var(--ap-page-foot) - min(12px, var(--ap-page-foot))), transparent calc(100% - var(--ap-page-foot))); mask-image: linear-gradient(to bottom, black calc(100% - var(--ap-page-foot) - min(12px, var(--ap-page-foot))), transparent calc(100% - var(--ap-page-foot))); }')
    // THE STRIP COMES AND GOES WITH ITS PLATE: the room is a registered length that moves on the bar's own time and curve, in (rl-bar-in) and out (rl-bar-out), so the list's end is the bar's top edge in every frame
    expect(rules).toContain("@property --ap-page-foot { syntax: '<length>'; inherits: false; initial-value: 0px; }")
    const comes = /\.rl-unsaved-bar \{[^}]*animation: rl-bar-in (calc\(240ms \* var\(--motion-scale, 1\)\)) (var\(--ease-strong, ease-out\)) both/.exec(rules), goes = /\.rl-unsaved-bar\[data-closing\] \{ animation: rl-bar-out (calc\(240ms \* var\(--motion-scale, 1\)\)) (cubic-bezier\([^)]*\)) both/.exec(rules)
    expect(comes && goes, 'the bar\'s own two movements').toBeTruthy()
    expect(comes![1], 'one time, both ways').toBe(goes![1])
    expect(rules, 'in: the bar\'s time and curve; declared on the list itself, so it is there before the mark comes and after it has gone').toContain(`.app .ap-settings--embedded .bs-main { transition: --ap-page-foot ${comes![1]} ${comes![2]}; }`)
    expect(rules, 'out: the bar\'s leaving curve').toContain(`html[data-rl-bar='out'] .app .ap-settings--embedded .bs-main { transition-timing-function: ${goes![2]}; }`)
    expect(rules, 'the bar slides in from under the foot by its whole height and the 16 px: exactly the room').toMatch(/@keyframes rl-bar-in \{ from \{ opacity: 0; transform: translateY\(calc\(100% \+ 16px\)\); \} \}\s*@keyframes rl-bar-out \{ to \{ opacity: 0; transform: translateY\(calc\(100% \+ 16px\)\); \} \}/)
    expect(rules, 'reduced motion: at once, as the bar').toContain('@media (prefers-reduced-motion: reduce) { .app .ap-settings--embedded .bs-main { transition: none; } }')
    expect(rules).toContain('.app[data-reduced-motion="true"] .ap-settings--embedded .bs-main { transition: none; }')
    expect(rules).toContain('html[data-rl-bar] .app.au[data-glass] .rl-unsaved-bar { --au-glass-filter: var(--ap-glass-still); background: var(--au-glass); -webkit-backdrop-filter: var(--au-glass-filter); backdrop-filter: var(--au-glass-filter); box-shadow: none; color: var(--au-1); }')
    for (const rule of rules.match(/[^{}]*\.rl-unsaved-bar[^{}]*\{[^}]*var\(--au-glass\)[^}]*\}/g) ?? []) expect(rule.trim(), 'never glass without the strip').toMatch(/^html\[data-rl-bar\]/)
  })
  // 25 Dec, after the pictures of the joined app: Neon Coast on Matte in Light showed the question card, the Chats list and the More menu pure white on its pink pane, while every other look takes the pane's
  // tone. The light glass lifts what is behind it by 1.32 (parts.css, 22 Dec, for 4.5:1 over a bright desktop); on a see-through pane it has nothing to lift, but a theme's field drawn in the page it lifts
  // to white. No drawing and no word of the founder's stands behind the lift, and his soft glass "lets the colour behind through".
  it('THE LIGHT GLASS ON A DRAWN FIELD: no lift where a theme\'s field is drawn in the page, so a pale tint stays a tint and the plate is still lighter than its pane', () => {
    const own = /html\[data-ground="frame"\] \.app\[data-theme='light'\]\.au\[data-glass\], html\[data-ground="frame"\] \.app\[data-theme='light'\]\.au\[data-glass\] \.ap-app \{ --au-glass-filter: ([^;]+); \}/.exec(look)?.[1]
    expect(own, 'the panel\'s own filter for the light glass over a drawn field').toBe('blur(30px) saturate(1.5)')
    // what a plate shows over a field: the filter as the browser applies it (saturate, then brightness, each clipped), then the white veil
    const veil = Number(/--au-glass: rgb\(255 255 255 \/ (\.\d+)\);/.exec(css)?.[1])
    const shown = (filter: string, field: number[]): number[] => {
      const s = Number(/saturate\(([\d.]+)\)/.exec(filter)?.[1] ?? 1), b = Number(/brightness\(([\d.]+)\)/.exec(filter)?.[1] ?? 1), clip = (v: number) => Math.min(255, Math.max(0, v)), [r, g, bl] = field as [number, number, number]
      const sat = [(.213 + .787 * s) * r + (.715 - .715 * s) * g + (.072 - .072 * s) * bl, (.213 - .213 * s) * r + (.715 + .285 * s) * g + (.072 - .072 * s) * bl, (.213 - .213 * s) * r + (.715 - .715 * s) * g + (.072 + .928 * s) * bl].map(clip)
      return sat.map(v => clip(v * b) * (1 - veil) + 255 * veil)
    }
    const light = (c: number[]) => .2126 * c[0]! + .7152 * c[1]! + .0722 * c[2]!
    for (const field of [[238, 212, 223], [236, 212, 224], [244, 201, 210], [200, 212, 250], [255, 222, 205]]) { // pale fields: Neon Coast's day pinks and its sky, a peach
      const plate = shown(own ?? 'none', field), spread = Math.max(...plate) - Math.min(...plate)
      expect(spread, `${field}: the plate keeps the field's tint (it was 255,255,255 under the lift)`).toBeGreaterThanOrEqual(16)
      expect(light(plate), `${field}: and it is lighter than the field, so dark words read at least as well on it`).toBeGreaterThan(light(field))
    }
    // the same pink under the lift, as it was: white
    expect(shown('blur(30px) saturate(1.5) brightness(1.32)', [238, 212, 223]).map(Math.round)).toEqual([255, 255, 255])
  })
  it('PAY-DARK 2: with a thread the body clips, so its scrollbar can never come and go under the list (a ResizeObserver loop in a split)', () => {
    expect(look).toMatch(/\.ap-chat:not\(\[data-empty\]\) \.ap-chat__body:has\(> \.ap-messages-wrap\) \{ overflow-y: clip; \}/)
  })
})
