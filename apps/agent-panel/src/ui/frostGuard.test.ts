// SPDX-License-Identifier: AGPL-3.0-only
// R101 FROST (founder, 22 Nov: "opaque, plus ... frosted for everything"): every agent surface that floats over other content is painted by ONE material, defined in
// ui/r101-frost.css from the browser's own menu tokens (--menu-surface / --menu-backdrop / --menu-rim / --menu-e2). This guard fails when:
//   1 a stylesheet other than the material's sets a backdrop filter, or paints with the material's tokens itself (a second definition)
//   2 a floating rule (position fixed/absolute, z-index 10+) sets a translucent background and is not one of the material's surfaces (text behind would read through)
//   3 a component paints a float inline (style={{ backdropFilter }} or a translucent background)
//   4 the material loses its fallbacks (Reduce transparency, forced colours) or is no longer the last panel sheet
//   5 the agent surfaces drawn in the browser renderer (ask-box menus, starters, Connect-your-AI sheet) leave the browser's tokens or lose the same fallbacks
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(__dirname, '..', '..')
const browserSrc = path.resolve(root, '..', '..', 'src')
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) { if (name !== 'node_modules') walk(full, out) } else out.push(full)
  }
  return out
}
const rel = (f: string) => path.relative(root, f).split(path.sep).join('/')
type Rule = { file: string; selector: string; body: string }
const parse = (file: string, text: string): Rule[] => [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]*)\{([^{}]*)\}/g)].map(m => ({ file, selector: m[1].trim().replace(/\s+/g, ' '), body: m[2] }))
const FROST = 'src/ui/r101-frost.css'
const src = walk(path.join(root, 'src'))
const frostText = readFileSync(path.join(root, FROST), 'utf8')
const rules: Rule[] = src.filter(f => f.endsWith('.css')).flatMap(f => parse(rel(f), readFileSync(f, 'utf8')))
const others = rules.filter(r => r.file !== FROST)

/** The surfaces the material paints: the selector list of its main rule. */
const SURFACES = (() => {
  const m = /\.app :is\(([\s\S]*?)\)\s*\{\s*background:\s*var\(--ap-float-bg\)/.exec(frostText.replace(/\/\*[\s\S]*?\*\//g, ''))
  return m ? m[1].split(',').map(s => s.trim().replace(/\s+/g, ' ')).filter(Boolean) : []
})()

/** A background value that lets what is behind show: an alpha below 1, a glass token or a mix with transparent. */
function translucent(value: string): boolean {
  if (/var\(--(?:glass|menu-surface|frost-fill|popup-material)/.test(value)) return true
  if (/color-mix\([^)]*transparent/.test(value)) return true
  for (const m of value.matchAll(/rgba?\(((?:[^()]|\([^()]*\))*)\)/g)) {
    const inner = m[1]
    const slash = inner.split('/')
    let a: number | null = null
    if (slash.length > 1) a = parseFloat(slash[1])
    else if (inner.split(',').length === 4) a = parseFloat(inner.split(',')[3])
    if (a !== null && !Number.isNaN(a) && a < 1) return true
  }
  return false
}
const backgrounds = (body: string) => [...body.matchAll(/(?:^|[;\s])background(?:-color)?\s*:\s*([^;]*)/g)].map(m => m[1])
/** A rule that places something over the content: fixed or absolute with a z-index of 10 or more. */
const floating = (r: Rule) => /(?:^|[;\s])position\s*:\s*(?:fixed|absolute)/.test(r.body) && Number(/(?:^|[;\s])z-index\s*:\s*(\d+)/.exec(r.body)?.[1] ?? 0) >= 10

/** Dimmers behind a modal: not surfaces (nothing is written on them), so they keep a plain translucent wash. */
const DIMMERS = [/(?:^|[ .])ap-lightbox\b/] // 24 Dec: the schedule sheet and the Rules sheet have no scrim any more (they come out of what was pressed)

describe('the one floating material (R101 FROST)', () => {
  it('A1-10: the "…" menu of an AI on the Model page lies over the words of its own page, so it is the solid kind of the material', () => {
    const bare = frostText.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(bare).toContain('.app .ap-pop--rowmenu { --ap-float-bg: var(--ap-float-solid); --ap-float-filter: none; }')
    expect(bare).toContain('@media (forced-colors: active) { .app .ap-pop--rowmenu { --ap-float-bg: Canvas; } }')
  })
  it('the material lists its surfaces, so the guard below has something to hold', () => {
    for (const s of ['.ap-frost', '.ap-frost-solid', '.acira-panel', '.ap-pop:not(.au-top)', '.ap-ctxmenu', '.ap-jump', '.ap-shortcuts.ap-sheet', '.ap-rules-sheet.ap-sheet', '.ap-activity__drawer']) expect(SURFACES, s).toContain(s)
  })

  it('1 nothing else sets a backdrop filter or paints with the material tokens', () => {
    const out: string[] = []
    for (const r of others) {
      // the top line menus' glass (--au-glass-filter, parts.css) is the house's other material: the Rules sheet stands on it beside the schedule form (24 Dec)
      if (/(?:^|[;\s-])backdrop-filter\s*:(?!\s*none)/.test(r.body) && !/var\(--au-glass-filter\)/.test(r.body)) out.push(`${r.file} \`${r.selector}\`: backdrop-filter (use .ap-frost)`)
      if (/var\(--menu-(?:surface|backdrop|e2)\b/.test(r.body)) out.push(`${r.file} \`${r.selector}\`: paints with --menu-surface/--menu-backdrop/--menu-e2 (use .ap-frost)`)
    }
    expect(out).toEqual([])
  })

  it('2 a floating rule never sets a translucent background unless it is one of the material\'s surfaces or a dimmer', () => {
    const out: string[] = []
    for (const r of others) {
      if (!floating(r)) continue
      const parts = r.selector.split(',').map(s => s.trim())
      if (parts.every(p => DIMMERS.some(d => d.test(p)))) continue
      if (backgrounds(r.body).some(translucent)) out.push(`${r.file} \`${r.selector}\`: translucent background on a floating rule`)
    }
    expect(out).toEqual([])
  })

  it('2a a sticky header, footer or answers row is opaque (the thread scrolls under it: nothing may read through)', () => {
    const out: string[] = []
    for (const r of others) {
      if (!/(?:^|[;\s])position\s*:\s*sticky/.test(r.body)) continue
      if (backgrounds(r.body).some(translucent)) out.push(`${r.file} \`${r.selector}\`: translucent background on a sticky rule`)
    }
    expect(out).toEqual([])
  })

  it('2b a floating panel menu class sets no background of its own (the material paints it)', () => {
    const out: string[] = []
    const flat = SURFACES.map(s => s.replace(/^\./, '')).filter(s => !s.includes('.') && !/frost/.test(s))
    for (const r of others) {
      const parts = r.selector.split(',').map(s => s.trim())
      if (!parts.some(p => flat.some(c => new RegExp(`(?:^|[ >])\\.${c}$`).test(p)))) continue // only a rule whose own last class is a surface
      if (backgrounds(r.body).length) out.push(`${r.file} \`${r.selector}\`: sets a background (the material owns it)`)
    }
    expect(out).toEqual([])
  })

  it('3 no component paints a float inline', () => {
    const out: string[] = []
    for (const f of src.filter(x => x.endsWith('.tsx') && !/\.test\.tsx$/.test(x) && !/[\\/]dev[\\/]/.test(x))) {
      const t = readFileSync(f, 'utf8')
      if (/backdropFilter|backdrop-filter/.test(t)) out.push(`${rel(f)}: backdrop filter in a component`)
      for (const m of t.matchAll(/style=\{\{[^}]*background(?:Color)?\s*:\s*([^,}]*)/g)) if (translucent(m[1].replace(/['"`]/g, ''))) out.push(`${rel(f)}: translucent inline background ${m[1].trim()}`)
    }
    expect(out).toEqual([])
  })

  it('4 the material keeps its fallbacks and loads after every other panel sheet', () => {
    expect(frostText).toMatch(/\.app\.opaque-glass\s*\{[^}]*--ap-float-filter:\s*none/)
    expect(frostText).toMatch(/@media \(prefers-reduced-transparency: reduce\)[\s\S]*?--ap-float-filter:\s*none/)
    expect(frostText).toMatch(/@media \(forced-colors: active\)[\s\S]*?--ap-float-bg:\s*Canvas/)
    expect(frostText).toMatch(/\.ap-frost-solid\s*\{[^}]*--ap-float-filter:\s*none/)
    // the tone comes from the browser's tokens, never a literal colour
    expect(frostText.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d/)
    const main = readFileSync(path.join(root, 'src', 'main.tsx'), 'utf8')
    const imports = [...main.matchAll(/import '(\.\/[^']+\.css)'/g)].map(m => m[1])
    expect(imports.at(-1)).toBe('./ui/r101-frost.css')
  })

  it('5 the agent surfaces drawn in the browser renderer stay on the browser\'s tokens and keep the fallbacks', () => {
    const files = ['features/connect-ai/connect-ai.css', 'styles/new-tab-agent.css', 'styles/composer-box.css', 'styles/acira-box.css', 'styles/agent-chats.css', 'styles/agent-presence.css', 'styles/agent-group.css', 'styles/agent-side-pane.css']
    const out: string[] = [] // an `.au` box (New Tab, Your AI) uses the panel's own --au-glass-filter (its dim and lift), so the same soft glass is on the page and in the panel (22 Dec)
    for (const f of files) {
      for (const r of parse(f, readFileSync(path.join(browserSrc, f), 'utf8'))) {
        if (/(?:^|[;\s-])backdrop-filter\s*:/.test(r.body) && !/var\(--menu-backdrop/.test(r.body) && !/var\(--au-glass-filter\)/.test(r.body) && !/:\s*none/.test(r.body)) out.push(`${f} \`${r.selector}\`: its own backdrop filter`)
        if (floating(r) && !/scrim/.test(r.selector) && backgrounds(r.body).some(b => translucent(b) && !/var\(--menu-surface/.test(b))) out.push(`${f} \`${r.selector}\`: translucent background that is not --menu-surface`)
      }
    }
    expect(out).toEqual([])
    const sheet = readFileSync(path.join(browserSrc, 'features/connect-ai/connect-ai.css'), 'utf8')
    // A1-10 (the design audit of 25 Dec): the confirm sheet lies over the words of the page that opened it ("Set up Claude Code?" over "A coding agent uses its own login", "Check again") and they read
    // through its 90 % plate, between its own lines. A plate over words is solid: the menu tone laid over the window's own solid colour, and no live blur.
    const plate = /\.cai-sheet \{([^}]*)\}/.exec(sheet)?.[1] ?? ''
    expect(backgrounds(plate)).toEqual(['linear-gradient(var(--menu-surface, transparent), var(--menu-surface, transparent)), var(--overlay, var(--surface, Canvas))'])
    expect(plate).toContain('-webkit-backdrop-filter: none; backdrop-filter: none;')
    for (const [f, names] of [['features/connect-ai/connect-ai.css', '.cai-sheet'], ['styles/new-tab-agent.css', '.nt-box-try']] as const) {
      const t = readFileSync(path.join(browserSrc, f), 'utf8')
      expect(t, f).toContain(f === 'styles/new-tab-agent.css' ? `.app.opaque-glass ${names}` : `.app.opaque-glass :is(${names})`) // one name needs no :is (the New Tab's menu on the box is gone: the box draws its own)
      expect(t, f).toMatch(/@media \(prefers-reduced-transparency: reduce\)/)
      expect(t, f).toMatch(/@media \(forced-colors: active\)/)
    }
  })
})
