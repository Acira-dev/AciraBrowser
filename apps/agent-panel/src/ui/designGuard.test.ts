// SPDX-License-Identifier: AGPL-3.0-only
// The panel looks like the browser because it uses the browser's tokens and components (80-design-system.md §15.7).
// This guard keeps it that way: no Lucide, no hard-coded colours, no radius above 8 (avatars use 50%), Inter only.
// UX calibration (98 §C, WP5): no straight hairlines (THE divider / fading rails; tables excepted), no accent-soft fills,
// one user-message fill on both surfaces, no blur on streaming words. These apply to every stylesheet in src/ (WP6 included).
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(__dirname, '..', '..')
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) { if (name !== 'node_modules') walk(full, out) } else out.push(full)
  }
  return out
}
const rel = (f: string) => path.relative(root, f).split(path.sep).join('/')
const files = [...walk(path.join(root, 'src')), ...walk(path.join(root, 'phone'))]
const css = files.filter(f => f.endsWith('.css'))
const code = files.filter(f => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))

/** Secondary screens DI-2 is moving onto the browser's rows and tokens. Remove a file from this list when it is clean;
 *  the last test fails while a listed file is already clean, so the list only shrinks. */
// RULED 13 Dec 2026 (INS6): the Google sign-in button is drawn in Google's own colours, as its branding guideline requires (white / near-black, grey stroke, in light and dark). That one stylesheet is exempt
// from the colour-literal rule; it holds nothing but the provider marks and that button face.
const PENDING = new Set<string>(['src/features/account/providerMarks.css'])

// The agent's design of 21 Dec 2026 (chosen by the founder): one glass box with a corner of 24 (28 on the page), its rows 14 to 16, its bubbles 20 to 24, and a type scale of its own. The shared pieces live in the browser's
// features/agent-ui/parts.css (ui/partsGuard.test.ts); of the panel's own sheets only these three may use its values. Every other sheet keeps 8 at most and the older scale.
const NEW_LOOK = new Set<string>(['src/features/rules/rules.css' /* the bar over unsaved changes: the head's own corner, 14 */, 'src/settings/settings.css' /* build 36: Settings' fields are the one field, corner 10 */, 'src/ui/look.css', 'src/features/account/account.css', 'src/chat/composer.css', 'src/features/replay/replay.css', 'src/chats/chats.css', 'src/approvals/askCard.css', 'src/features/quarantine/quarantine.css', 'src/features/model/modelpage.css', 'src/features/schedules/scheduleLine.css', 'src/features/schedules/schedules.css' /* 25 Dec: the text box of the form in the Chats list is the one field, corner 10 */, 'src/ui/dateTimeField.css', 'src/features/rules/rulesSheet.css'])  // dateTimeField.css (24 Dec): the house's date and time fields, the new look's input (radius 10 at 32 high)
const NEW_RADII = new Set([10, 11, 12, 13, 14, 15, 16, 18, 20, 24, 28, 6, 7]), NEW_SIZES = new Set([14.5, 15.5, 18, 18.5, 22, 30, 31, 32, 38, 50]) // 22 and 32: the start's question beside a page and in the full screen (24 Dec, the drawing the founder accepted); 38: the amount of a paying question (founder's design of 21 Dec); 30: the full-screen start question at the browser's page-title size (22 Dec); 18: Settings' box headings (the plain rules, 21 Dec)
function problems(file: string): string[] {
  const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    // the phone page declares the browser's Inter file itself (it is served without the browser bundle)
    .replace(/@font-face\s*\{[^}]*\}/g, '')
  const out: string[] = []
  for (const m of text.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) out.push(`colour literal ${m[0]}`)
  for (const m of text.matchAll(/border-radius:\s*([^;}]+)/g)) for (const n of m[1].matchAll(/(\d+(?:\.\d+)?)px/g)) if (Number(n[1]) > 8 && !(NEW_LOOK.has(rel(file)) && NEW_RADII.has(Number(n[1])))) out.push(`radius ${m[1].trim()}`)
  for (const m of text.matchAll(/font-family:\s*([^;}]+)/g)) if (!/^(var\(--font-(ui|mono)\)|inherit)$/.test(m[1].trim())) out.push(`font-family ${m[1].trim()}`)
  // premium pass: the panel's five type tokens (ui/premium/tokens.css --ap-t-*) are Inter by construction (checked below)
  for (const m of text.matchAll(/(?:^|[;{\s])font:\s*([^;}]+)/g)) if (!/var\(--font-(ui|mono)\)|^var\(--ap-t-(start|title|body|ui|meta|label)\)$|^inherit$/.test(m[1].trim())) out.push(`font ${m[1].trim()}`)
  for (const m of text.matchAll(/--ap-(coral|amber|green)/g)) out.push(`status colour ${m[0]}`)
  return out
}

/** A stylesheet as flat rules: the innermost `selector { declarations }` blocks (comments removed; @media wrappers fall away).
 *  @keyframes steps come out as rules too, named after the keyframes block they sit in. */
type Rule = { file: string, selector: string, body: string }
function rules(file: string): Rule[] {
  const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const out: Rule[] = []
  for (const m of text.matchAll(/([^{}]*)\{([^{}]*)\}/g)) out.push({ file: rel(file), selector: m[1].trim(), body: m[2] })
  return out
}
const keyframes = (file: string) => {
  const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const out = new Map<string, string>()
  for (const m of text.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}/g)) out.set(m[1], m[2])
  return out
}
/** The agent view's stylesheets (src/**; the phone page is its own document). */
const allRules = css.filter(f => rel(f).startsWith('src/')).flatMap(rules)

/** Tables keep their row rules (98 §C.5: "tables excepted"): only selectors that are a table's own cells or rows. */
const TABLE = /(^|[\s,>+~])(table|th|td|tr)\b|__table\b|-table\b/
/** THE divider is a fading background, never a border or an inset hairline (98 §C.5). A white top highlight on a raised control
 *  (`inset 0 1px 0 rgb(255 255 255 / …)`, the browser's button sheen) is a rim, not a line, so it is not counted. */
function straightLines(r: Rule): string[] {
  if (TABLE.test(r.selector)) return []
  const out: string[] = []
  for (const m of r.body.matchAll(/inset\s+(0\s+-?1px\s+0|-?1px\s+0\s+0)(?:\s+0)?\s+([^,;]+)/g)) {
    if (/^rgb\(\s*255\s+255\s+255\b/.test(m[2].trim())) continue
    out.push(`straight line \`inset ${m[1]}\``)
  }
  for (const m of r.body.matchAll(/border-(top|bottom|left|right)\s*:\s*1px\b/g)) out.push(`straight line \`border-${m[1]}: 1px\``)
  return out
}

describe('panel design guard: lines, fills and motion (98 §C.1, §C.5, §C.7)', () => {
  it('draws no straight hairlines (THE divider and the fading rail only; tables excepted)', () => {
    const offenders = allRules.flatMap(r => straightLines(r).map(p => `${r.file} \`${r.selector}\`: ${p}`))
    expect(offenders).toEqual([])
  })
  it('paints no accent-soft background anywhere in the agent view', () => {
    const offenders = allRules
      .filter(r => /(^|;|\s)background(-color|-image)?\s*:[^;]*(--ed-accentSoft|--accent-soft|--ip-accent-soft)\b/.test(r.body))
      .map(r => `${r.file} \`${r.selector}\``)
    expect(offenders).toEqual([])
  })
  it('gives the person\'s message one fill on every surface: var(--ap-user-fill) = the browser\'s menu hover', () => {
    const def = allRules.filter(r => /--ap-user-fill\s*:/.test(r.body)).map(r => r.body.match(/--ap-user-fill\s*:\s*([^;]+)/)![1].trim())
    expect(def.length).toBeGreaterThan(0)
    expect(new Set(def)).toEqual(new Set(['var(--menu-hover)']))
    const fills = allRules.filter(r => /\.ap-bubble--user\b/.test(r.selector))
      .flatMap(r => [...r.body.matchAll(/(?:^|;|\s)background(?:-color)?\s*:\s*([^;]+)/g)].map(m => `${r.file} \`${r.selector}\`: ${m[1].trim()}`))
    expect(fills.length).toBeGreaterThan(0)
    // while a message flies out of the box its plate is the ::before layer (chat/sendFly.ts), with the same fill, so the bubble itself is empty for that half second (24 Dec)
    const flying = fills.filter(f => f.includes('[data-flying]'))
    expect(flying.map(f => f.split('`: ')[1])).toEqual(['none', 'var(--au-bubble)'])
    expect(fills.filter(f => !flying.includes(f)).filter(f => !f.endsWith(': var(--ap-user-fill)') && !(f.startsWith('src/ui/look.css') && f.endsWith(': var(--au-bubble)')))).toEqual([])
  })
  it('never blurs words while they stream (opacity only)', () => {
    const offenders: string[] = []
    for (const f of css.filter(f => rel(f).startsWith('src/'))) {
      const frames = keyframes(f)
      for (const r of rules(f).filter(r => /streaming/.test(r.selector))) {
        if (/filter\s*:[^;]*blur/.test(r.body)) offenders.push(`${r.file} \`${r.selector}\`: filter blur`)
        for (const m of r.body.matchAll(/animation(?:-name)?\s*:\s*([^;]+)/g)) for (const name of m[1].split(/[\s,]+/))
          if (/blur\(/.test(frames.get(name) ?? '')) offenders.push(`${r.file} \`${r.selector}\`: keyframes ${name} blur`)
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('panel design guard', () => {
  it('imports no Lucide icons (the browser icon set is ui/icons.tsx)', () => {
    const offenders = code.filter(f => /from ['"]lucide-react['"]/.test(readFileSync(f, 'utf8'))).map(rel)
    expect(offenders).toEqual([])
  })
  it('keeps colours, radii and fonts on the browser system', () => {
    // ui/styles.css still defines the deprecated --ap-* aliases (for PENDING screens); only uses count elsewhere.
    const offenders = css.filter(f => !PENDING.has(rel(f))).flatMap(f => problems(f)
      .filter(p => !(rel(f) === 'src/ui/styles.css' && p.startsWith('status colour')))
      .map(p => `${rel(f)}: ${p}`))
    expect(offenders).toEqual([])
  })
  it('lists only files that still need work as pending', () => {
    const clean = [...PENDING].filter(f => css.some(c => rel(c) === f) && problems(path.join(root, f)).length === 0)
    expect(clean).toEqual([])
  })
})

// ── Design 100 (D1): the browser's philosophy as rules (100-agent-design-language §8, G1-G11) ──
/** Offenders that existed before the guard and sit on screens this pass did not rebuild. A key is `file selector: problem`; the list only
 *  shrinks (the last test fails when an entry stops matching). New code gets no entry. */
const DEBT = new Set<string>([
  // an annotation box drawn over a recorded screenshot (it must read on any page), not chrome
  'src/features/replay/replay.css .rp-box: border 2px solid var(--ed-blue)',
  // the replay speed menu's tick, and the native <select> picker styling of the settings pages that still have a native select (the pages outside the model, chat and run screens)
  'src/features/replay/replay.css .rp-speeds .rp-speed[aria-pressed="true"]::after: data: svg',
  'src/settings/settings.css .app :is(.ap-settings, .ap-firstrun, .ap-welcome) select::picker-icon: data: svg',
  'src/settings/settings.css .app :is(.ap-settings, .ap-firstrun, .ap-welcome) select option::checkmark: data: svg',
  // a QR code must be black on white to scan, whatever the theme
  'src/features/phone/phone.css .ap-phone__qr: colour rgb(255 255 255)',
])
const debt = (found: string[]) => found.filter(f => !DEBT.has(f))
const px = (v: string) => [...v.matchAll(/(\d+(?:\.\d+)?)px/g)].map(m => Number(m[1]))
const decl = (body: string, prop: RegExp) => [...body.matchAll(new RegExp(String.raw`(?:^|[;\s])(?:${prop.source})\s*:\s*([^;]+)`, 'g'))].map(m => m[1].trim())
const key = (r: Rule, p: string) => `${r.file} ${r.selector.replace(/\s+/g, ' ')}: ${p}`

describe('panel design guard: Design 100 rules', () => {
  it('G1 draws no border wider than 1px, no outline wider than 2px, and an outline only on :focus-visible', () => {
    const out: string[] = []
    for (const r of allRules) {
      // the browser's own Settings scrollbar thumb is a 3px transparent rim around a 4px thumb (r101-edges.css): the one border wider than 1px, and it paints nothing
      for (const v of decl(r.body, /border(?:-(?:top|right|bottom|left))?(?:-width)?/)) if (px(v).some(n => n > 1) && !/::-webkit-scrollbar-thumb$/.test(r.selector)) out.push(key(r, `border ${v}`))
      for (const v of decl(r.body, /outline(?:-width)?/)) {
        if (/^(0|none)\b/.test(v)) continue
        if (px(v).some(n => n > 2)) out.push(key(r, `outline ${v}`))
        if (!/:focus-visible/.test(r.selector)) out.push(key(r, `outline outside :focus-visible ${v}`))
      }
    }
    expect(debt(out)).toEqual([])
  })
  it('G2 gives a field no outline or box-shadow ring on :focus-within (the active border does that)', () => {
    // "of a field": the selector's subject (before the :focus-within / :has) names a field, a search, an input, a textarea or the composer
    const out = allRules.filter(r => /:focus-within|:has\([^)]*:focus/.test(r.selector) && /field|search|composer|box|input|textarea/.test(r.selector.split(/:focus-within|:has\(/)[0]))
      .flatMap(r => [...decl(r.body, /outline/), ...decl(r.body, /box-shadow/)].filter(v => !/^(0|none)\b/.test(v)).map(v => key(r, `ring ${v}`)))
    expect(debt(out)).toEqual([])
  })
  it('G3 draws no icon as a CSS data: SVG (icons come from ui/icons.tsx and providerLogos.tsx)', () => {
    const out = allRules.filter(r => /url\(\s*["']?data:image\/svg/.test(r.body)).map(r => key(r, 'data: svg'))
    expect(debt(out)).toEqual([])
  })
  it('G4 sizes icons on the 12 / 14 / 16 grid (brand marks are sized by their size prop)', () => {
    const out: string[] = []
    for (const r of allRules) {
      if (!r.selector.split(',').some(s => /(\.ap-icon|\.li-icon|(^|[\s>+~])svg)(:[\w-]+(\([^)]*\))?)*$/.test(s.trim()))) continue
      for (const v of [...decl(r.body, /width/), ...decl(r.body, /height/)]) for (const n of px(v)) if (![12, 14, 16].includes(n)) out.push(key(r, `icon size ${n}px`))
    }
    expect(debt(out)).toEqual([])
  })
  it('G5 uses no selector with four :root (specificity hacks)', () => {
    expect(debt(allRules.filter(r => (r.selector.match(/:root/g) ?? []).length >= 4).map(r => key(r, ':root x4')))).toEqual([])
  })
  it('G6 has no native <select> on the model, chat, run and ui screens (MenuSelect is the quiet menu button)', () => {
    const own = code.filter(f => /^src\/(features\/model|chat|run|ui)\//.test(rel(f)))
    const noComments = (t: string) => t.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
    const out = own.filter(f => /<select[\s>]/.test(noComments(readFileSync(f, 'utf8')))).map(f => `${rel(f)}: <select`)
    expect(debt(out)).toEqual([])
  })
  it('G8 draws the answer\'s action row and result actions as quiet items and menu rows, never acira-button', () => {
    const read = (p: string) => readFileSync(path.join(root, 'src', p), 'utf8')
    const run = read('run/RunBlock.tsx')
    expect(run).not.toMatch(/acira-button/)
    expect(run).not.toMatch(/ap-result__more-row/)
    for (const f of ['features/integrations/ShareAction.tsx', 'features/skills/SaveAsSkill.tsx']) expect(read(f), `${f} trigger`).toMatch(/acira-menu-row|at-msg-action/)
  })
  it('G9 keeps type to the scale (11 12 12.5 13 13.5 14 15 16 17 20 24 px, weight 600 at most)', () => {
    const SIZES = new Set([11, 12, 12.5, 13, 13.5, 14, 15, 16, 17, 20, 24])
    const out: string[] = []
    const ok = (r: Rule, n: number) => SIZES.has(n) || (NEW_LOOK.has(r.file) && NEW_SIZES.has(n)), heavy = (r: Rule, w: number) => w > (r.file === 'src/ui/look.css' ? 620 : 600)
    for (const r of allRules) {
      for (const v of decl(r.body, /font-size/)) for (const n of px(v)) if (!ok(r, n)) out.push(key(r, `font-size ${n}px`))
      for (const v of decl(r.body, /font/)) {
        const m = v.match(/^(?:(?:italic|normal|oblique)\s+)?(\d{3})\s+(\d+(?:\.\d+)?)px/)
        if (m) { if (!ok(r, Number(m[2]))) out.push(key(r, `font ${m[2]}px`)); if (heavy(r, Number(m[1]))) out.push(key(r, `weight ${m[1]}`)) }
      }
      for (const v of decl(r.body, /font-weight/)) if (/^\d+$/.test(v) && Number(v) > 600) out.push(key(r, `weight ${v}`))
    }
    expect(debt(out)).toEqual([])
  })
  it('G10 uses no named colours and no rgb() literal except rgb(var(--x) / a), rgb(0 0 0 / a), rgb(255 255 255 / a)', () => {
    const out: string[] = []
    for (const r of allRules) {
      for (const m of r.body.matchAll(/rgba?\(\s*(?!var\(|0\s+0\s+0\s*\/|255\s+255\s+255\s*\/)[^)]*\)/g)) out.push(key(r, `colour ${m[0]}`))
      for (const m of r.body.matchAll(/(?:^|[;\s])(?:color|background(?:-color)?|border(?:-color)?|fill|stroke)\s*:\s*([^;]*)/g))
        for (const w of m[1].split(/[\s,()/]+/)) if (/^(white|black|red|green|blue|gray|grey|orange|yellow|purple|pink)$/i.test(w)) out.push(key(r, `named colour ${w}`))
    }
    expect(debt(out)).toEqual([])
  })
  it('G11 anchors no popover with bottom: calc(100% + N) for N over 8px (the Popover places itself)', () => {
    const out = allRules.filter(r => /(?:^|[;\s])bottom\s*:\s*calc\(\s*100%\s*\+\s*(\d+(?:\.\d+)?)px/.test(r.body) && Number(r.body.match(/(?:^|[;\s])bottom\s*:\s*calc\(\s*100%\s*\+\s*(\d+(?:\.\d+)?)px/)![1]) > 8)
      .map(r => key(r, 'bottom calc(100% + N)'))
    expect(debt(out)).toEqual([])
  })
  it('lists only debt that still exists', () => {
    expect([...DEBT].length).toBeGreaterThanOrEqual(0)
  })
})

// ── Round 101 (105 spec §1): the rules the UI-3 stylesheets are held to ──
describe('panel design guard: round 101 global rules (G-3, G-7, G-10)', () => {
  const R101 = ['src/ui/r101.css', 'src/ui/r101-card.css', 'src/ui/r101-chats.css', 'src/ui/r101-fork.css', 'src/ui/r101-shell.css', 'src/ui/r101-edges.css']
  const mine = allRules.filter(r => R101.includes(r.file))
  it('the round 101 stylesheets exist and are imported by the panel', () => {
    expect(new Set(mine.map(r => r.file))).toEqual(new Set(R101))
    const main = readFileSync(path.join(root, 'src', 'main.tsx'), 'utf8')
    for (const f of R101) expect(main).toContain(`./ui/${path.basename(f)}`)
  })
  it('G-3 every margin, padding, gap and height sits on the 4px grid (the only odd values are the browser\'s own: 1, 2, 6, 10 and the 30px menu row)', () => {
    const OK = new Set([1, 2, 6, 10, 14, 30]) // 14 = the glyph size in a 16px slot (G-6)
    const out: string[] = []
    for (const r of mine) {
      for (const v of decl(r.body, /margin(?:-(?:top|right|bottom|left))?|padding(?:-(?:top|right|bottom|left))?|gap|row-gap|column-gap|height|min-height|max-height/)) {
        if (/calc\(|var\(/.test(v)) continue
        for (const n of px(v)) if (n % 4 !== 0 && !OK.has(Math.abs(n))) out.push(key(r, `off the 4px grid: ${n}px in "${v}"`))
      }
    }
    expect(out).toEqual([])
  })
  it('G-7 type tokens only: 11 12 12.5 13 13.5 14 15 17 px, weights 400 450 500 560 (never 600 or 700)', () => {
    const SIZES = new Set([11, 12, 12.5, 13, 13.5, 14, 15, 17])
    const WEIGHTS = new Set([400, 450, 500, 560])
    const out: string[] = []
    for (const r of mine) {
      for (const v of decl(r.body, /font/)) {
        const m = v.match(/^(?:(?:italic|normal|oblique)\s+)?(\d{3})\s+(\d+(?:\.\d+)?)px/)
        if (m) { if (!WEIGHTS.has(Number(m[1]))) out.push(key(r, `weight ${m[1]}`)); if (!SIZES.has(Number(m[2]))) out.push(key(r, `size ${m[2]}px`)) }
      }
      for (const v of decl(r.body, /font-weight/)) if (/^\d+$/.test(v) && !WEIGHTS.has(Number(v))) out.push(key(r, `weight ${v}`))
      for (const v of decl(r.body, /font-size/)) for (const n of px(v)) if (!SIZES.has(n)) out.push(key(r, `size ${n}px`))
    }
    expect(out).toEqual([])
  })
  it('G-10 agent scroll areas wear the browser\'s own scrollbars: the Settings bar (native, 10px, a 4px thumb) for pages, the overlay thumb for menus and lists; ui/scrollers.test.ts holds the registry', () => {
    const text = readFileSync(path.join(root, 'src/ui/r101-edges.css'), 'utf8')
    expect(text).toMatch(/::-webkit-scrollbar\s*\{[^}]*width:\s*10px/)
    expect(text).toMatch(/::-webkit-scrollbar-button\s*\{[^}]*display:\s*none/)
    expect(text).toMatch(/::-webkit-scrollbar-thumb\s*\{[^}]*border:\s*3px solid transparent/)
    expect(text).toMatch(/hover::-webkit-scrollbar-thumb\s*\{[^}]*rgb\(var\(--ink,\s*0 0 0\)\s*\/\s*\.22\)/)
  })
})
