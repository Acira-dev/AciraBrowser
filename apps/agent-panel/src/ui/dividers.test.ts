// SPDX-License-Identifier: AGPL-3.0-only
// Round 101 (UI-11, founder S16: "make the dividers have the faded ends", on the agent's Settings pages and everywhere else the agent draws): every HORIZONTAL divider of the agent view fades out at both ends,
// drawn with the browser's own fading line `--divider` (a 1px background, or the border image of a 1px border). This guard fails a stylesheet that draws one without it.
// Allowed, with the reason, below: cell rules that box a table, the 1px progress line of an arming button. The vertical chats-column seam (S10) is a pseudo-element on the column's edge, not a horizontal line.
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
const all = walk(path.join(root, 'src'))
type Rule = { file: string; selector: string; body: string }
const parse = (f: string): Rule[] => [...readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]*)\{([^{}]*)\}/g)].map(m => ({ file: rel(f), selector: m[1].trim().replace(/\s+/g, ' '), body: m[2] }))
const rules = all.filter(f => f.endsWith('.css')).flatMap(parse)
const EDGES = 'src/ui/r101-edges.css'

/** Horizontal lines the agent view may draw as they are, and why. */
const ALLOW: Record<string, string> = {
  '.lv-table th, .lv-table td': 'a table: the cell rules box the grid (founder S16 keeps table borders)',
  '.ap-table th, .ap-table td': 'a table: the cell rules box the grid',
  '.app.style-acira .acira-btn.is-dark[data-arming]:disabled::after': 'the 1px progress line of a button that arms; not a divider',
}

/** The declarations of a rule that draw a horizontal line: a top/bottom border, an inset one-pixel shadow along the top or bottom edge, a 1px-high ::before/::after. */
function lines(r: Rule): string[] {
  const out: string[] = []
  for (const m of r.body.matchAll(/(border-top|border-bottom|border-block-start|border-block-end)\s*:\s*([^;]*)/g)) {
    if (/^\s*(0|none)\b/.test(m[2]) || /transparent\s*$/.test(m[2]) && !/solid/.test(m[2])) continue
    if (/\b[1-9](?:\.\d+)?px\b|\bthin\b/.test(m[2])) out.push(`${m[1]}: ${m[2].trim()}`)
  }
  for (const m of r.body.matchAll(/box-shadow\s*:\s*([^;]*)/g)) if (/inset\s+0\s+-?1px\s+0\b/.test(m[1])) out.push(`box-shadow: ${m[1].trim()}`)
  if (/::(?:before|after)/.test(r.selector) && /content\s*:/.test(r.body) && /(?:^|[;\s])height\s*:\s*1px/.test(r.body) && /background(?:-color)?\s*:/.test(r.body) && !/var\(--divider\)/.test(r.body)) out.push('a 1px-high pseudo-element line')
  return out
}

describe('dividers (family 5): the browser\'s fading line, never a full-strength border', () => {
  it('no agent stylesheet draws a horizontal line unfaded unless it is a listed exception', () => {
    const bad: string[] = []
    for (const r of rules) {
      if (r.file === EDGES) continue
      const drawn = lines(r)
      if (drawn.length === 0) continue
      if (/var\(--divider\)/.test(r.body) || /border-image\s*:/.test(r.body)) continue
      if (ALLOW[r.selector]) continue
      bad.push(`${r.file}: "${r.selector}" draws ${drawn.join('; ')}: use background: var(--divider) center top / 100% 1px no-repeat, or list it in r101-edges.css family 5`)
    }
    expect(bad).toEqual([])
  })

  it('lists only exceptions that still exist', () => {
    const present = new Set(rules.filter(r => lines(r).length > 0).map(r => r.selector))
    expect(Object.keys(ALLOW).filter(k => !present.has(k))).toEqual([])
  })

  it('the shared rule is the browser\'s fading line as the border image of the Settings fold and sub-group rules', () => {
    const css = readFileSync(path.join(root, EDGES), 'utf8')
    expect(css).toMatch(/\.app :is\(\.st-fold, \.st-subgroup\) \{ border-image: var\(--divider\) 1; \}/)
  })

  it('every browser-owned class the agent pages use that draws a top or bottom border is in the shared rule', () => {
    const browser = path.resolve(root, '..', '..', 'src')
    const owned = ['features/settings/settings.css', 'features/browser-settings.css'].map(f => path.join(browser, f)).filter(f => { try { statSync(f); return true } catch { return false } }).flatMap(parse)
    const tsx = all.filter(f => /\.tsx$/.test(f) && !/\.test\.tsx$/.test(f)).map(f => readFileSync(f, 'utf8')).join('\n')
    const shared = readFileSync(path.join(root, EDGES), 'utf8')
    const missing: string[] = []
    for (const r of owned) {
      if (!lines(r).some(l => /^border-(?:top|bottom)/.test(l))) continue
      for (const m of r.selector.matchAll(/(?:^|[\s,>+~])\.((?:st|ab|nt)-[\w-]+)\s*$/g)) {
        const cls = m[1]!
        if (new RegExp(`['"\\s\`]${cls}['"\\s\`]`).test(tsx) && !shared.includes(`.${cls}`)) missing.push(`${r.file}: .${cls}`)
      }
    }
    expect(missing).toEqual([])
  })
})
