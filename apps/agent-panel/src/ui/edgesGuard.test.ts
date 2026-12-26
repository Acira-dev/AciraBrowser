// SPDX-License-Identifier: AGPL-3.0-only
// Round 101 (UI-11): the other three families of "every other similar issue everywhere" cannot come back (the scrollers have ui/scrollers.test.ts).
//   2 labels   a section label over a list sits on the content edge of the rows under it (r101-edges.css), no stylesheet moves it back onto their text edge
//   3 current  the current / selected / changed item is a plate and ink weight: never a bar, a line or a dot a few px wide
//   4 anatomy  a menu row has its icon column (never a blank slot), its on/off control is the browser's own switch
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
const rules: Rule[] = all.filter(f => f.endsWith('.css')).flatMap(f => {
  const text = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  return [...text.matchAll(/([^{}]*)\{([^{}]*)\}/g)].map(m => ({ file: rel(f), selector: m[1].trim().replace(/\s+/g, ' '), body: m[2] }))
})
const sources = all.filter(f => /\.tsx$/.test(f) && !/\.test\.tsx$/.test(f) && !/[\\/]dev[\\/]/.test(f))
const EDGES = 'src/ui/r101-edges.css'

/** A selector that says "this is the current / selected / active / changed one". */
const STATE = /\[(?:data-(?:current|selected|active|changed|checked|on)|aria-(?:current|selected|checked|pressed))|:checked|\.(?:is-)?(?:active|current|selected)\b/

describe('current / selected items (family 3): a plate and ink weight, never a bar', () => {
  /** Debt that still exists, owned by another builder: the list only shrinks. */
  const PENDING = new Set<string>([])
  const bars: string[] = []
  for (const r of rules) {
    if (!STATE.test(r.selector)) continue
    const k = `${r.file}: ${r.selector}`
    // a pseudo-element bar a few px wide or short
    if (/::(?:before|after)/.test(r.selector) && /content\s*:/.test(r.body)) {
      for (const m of r.body.matchAll(/(?:^|[;\s])(width|height)\s*:\s*(\d+(?:\.\d+)?)px/g)) if (Number(m[2]) < 3) bars.push(k)
    }
    // a bar drawn as an inset shadow or a thick left border on the item itself
    if (/box-shadow\s*:\s*inset\s+-?[1-3]px\s+0\s+0\s+(?:0\s+)?(?:var|rgb)/.test(r.body)) bars.push(k)
    if (/border-(?:left|inline-start)\s*:\s*[2-9]px/.test(r.body)) bars.push(k)
  }
  it('draws no current / selected / changed marker as a bar (under 3px wide) or a one-sided shadow or border', () => {
    expect([...new Set(bars)].filter(k => !PENDING.has(k))).toEqual([])
  })
  it('lists only marker bars that still exist', () => {
    expect([...PENDING].filter(k => !bars.includes(k))).toEqual([])
  })
  it('marks the current chat with the selected plate, the same one the box gives a chosen row, and no bar', () => {
    const chats = readFileSync(path.join(root, 'src/chats/chats.css'), 'utf8')
    expect(chats).toMatch(/\.ap-chatrow\[data-current\] \{ background: var\(--au-soft2\); \}/)
  })
})

describe('section labels (family 2): the content edge of the rows under them', () => {
  it('only r101-edges.css sets the padding of a menu or list label (a stylesheet that does it again would move it back onto the text edge)', () => {
    const out: string[] = []
    for (const r of rules) {
      if (r.file === EDGES) continue
      // the premium pass's list sheet sets the label's padding on purpose (a label sits 16px under its group, 4px over its rows; CRAFT.md)
      if (/premium[\\/]lists\.css$|chats[\\/]chats\.css$/.test(r.file)) continue
      const last = r.selector.split(',').map(s => s.trim().split(/[\s>+~]+/).filter(Boolean).at(-1) ?? '')
      if (!last.some(s => /\.(?:ap-pop__heading|ap-mdl__title|acira-menu-label)\b/.test(s))) continue
      if (/(?:^|[;\s])padding(?:-(?:left|inline-start|inline))?\s*:/.test(r.body)) out.push(`${r.file}: ${r.selector}`)
    }
    expect(out).toEqual([])
  })
  it('the label rule puts 8px on both sides (the browser\'s .menu-heading padding 0 8px)', () => {
    const r = rules.find(x => x.file === EDGES && /\.ap-pop__heading/.test(x.selector))!
    expect(r.body).toMatch(/padding:\s*12px 8px 4px;/)
  })
  it('no group label in a list is padded onto the rows\' text edge (32px)', () => {
    const out = rules.filter(r => /(?:heading|__title|menu-label)$/.test(r.selector.split(',').at(-1)!.trim()) && /padding(?:-left|-inline-start)?\s*:[^;]*\b(?:32|36)px/.test(r.body)).map(r => `${r.file}: ${r.selector}`)
    expect(out).toEqual([])
  })
})

describe('menu row anatomy (family 4)', () => {
  const text = (f: string) => readFileSync(f, 'utf8')
  it('no menu row opens with a blank icon slot: a row without an icon in a menu whose siblings have one is given the browser\'s icon', () => {
    const out: string[] = []
    for (const f of sources) {
      const t = text(f)
      for (const m of t.matchAll(/acira-menu-row[^>]*>\s*<span(?: aria-hidden="true")?\s*\/>/g)) out.push(`${rel(f)}: ${m[0].slice(0, 80)}`)
    }
    expect(out).toEqual([])
  })
  it('an on/off control in a browser menu row is the browser\'s own switch (shields-switch menu-switch); in the agent\'s own rows it is the shared Switch (features/agent-ui), never a third one', () => {
    const out: string[] = []
    for (const f of sources) {
      text(f).split('\n').forEach((line, i) => { if (/acira-menu-row/.test(line) && /switch/i.test(line) && !/shields-switch/.test(line)) out.push(`${rel(f)}:${i + 1}`) })
    }
    expect(out).toEqual([])
  })
  it('the model menu\'s rows share one anatomy: an icon column, the label, a trailing slot; the switch row has its icon', () => {
    const t = text(path.join(root, '..', '..', 'src/features/agent-choice/ModelMenu.tsx'))
    // PICK (23 Nov): "Use for new chats" is gone (a pick is the default at once); the switch row left is Fast mode, with its icon
    expect(t).not.toMatch(/mm\.useNew|useForNew/)
    expect(t).toMatch(/<Zap size=\{16\} className="acira-menu-icon" \/><span className="mm-text"><span className="acira-menu-title">\{t\('mm\.fast'\)\}<\/span>[\s\S]*?<span className="shields-switch menu-switch"/)
    // no row of the shared menu opens with a blank icon slot (the scan above reads the panel's own sources only)
    expect(t.match(/acira-menu-row[^>]*>\s*<span(?: aria-hidden="true")?\s*\/>/g) ?? []).toEqual([])
    expect(t).not.toMatch(/ap-mem__switch/)
  })
})

describe('the thread edge fade (UI-PASS)', () => {
  it('fades the thread at both ends by exactly its padding (r101.css 2.7), leaving the native bar\'s strip unmasked, in both directions', () => {
    const t = readFileSync(path.join(root, EDGES), 'utf8')
    expect(t).toMatch(/\.app \.ap-messages \{[^}]*--thread-fade: linear-gradient\(to bottom, transparent, black 24px, black calc\(100% - 28px\), transparent\)/)
    expect(t).toMatch(/\.app \.ap-messages:dir\(rtl\) \{/)
    expect(readFileSync(path.join(root, 'src/ui/r101.css'), 'utf8')).toMatch(/\.app \.ap-messages \{ padding-top: 24px; \}/)
    // in the chat the foot has no fade: the words go on behind the glass box and are cut only where something else stands over it (--au-cut)
    expect(readFileSync(path.join(root, 'src/ui/look.css'), 'utf8')).toMatch(/--thread-fade: linear-gradient\(to bottom, black calc\(100% - var\(--au-cut, 0px\) - var\(--au-fade, 1px\)\), transparent calc\(100% - var\(--au-cut, 0px\)\)\)/)
  })
})
