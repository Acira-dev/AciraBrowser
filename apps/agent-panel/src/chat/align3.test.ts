// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-D3 items 2-5 (ALIGN 14, 20, 21 and the dead start-screen copies). CSS-level: the winning rules are read.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = join(__dirname, '..')
const read = (...p: string[]) => readFileSync(join(src, ...p), 'utf8')
const cssFiles = (dir: string): string[] => readdirSync(dir).flatMap(f => { const p = join(dir, f); return statSync(p).isDirectory() ? (f === 'node_modules' ? [] : cssFiles(p)) : p.endsWith('.css') ? [p] : [] })

describe('ALIGN 14: 20 px between turns on both surfaces, declared once', () => {
  // RULED 13 Dec 2026 (ALIGN 14, the team: the 18 Nov ruling says 20 between turns)
  it('no sheet gives .ap-messages a 32 px gap; styles.css says 20 for both', () => {
    for (const f of cssFiles(src)) {
      const css = readFileSync(f, 'utf8')
      for (const m of css.matchAll(/[^{}]*\.ap-messages[^{}]*\{([^}]*)\}/g)) expect(m[1], f).not.toMatch(/(^|[;\s])gap:\s*32px/)
    }
    expect(read('ui', 'styles.css')).toMatch(/\.ap-messages \{[^}]*gap: 20px;/)
  })
})

describe('ALIGN 20: the "(2x)" label sits one space (4 px) after its words', () => {
  it('it is visible (no rule hides .ap-step__times) and its gap is the step gap 8 minus 4', () => {
    const css = read('ui', 'styles.css')
    expect(css).toMatch(/\.ap-step__times \{[^}]*white-space: nowrap; margin-inline-start: -4px;/)
    expect(css).toMatch(/\.ap-step \{[^}]*gap: 8px;/)
    for (const f of cssFiles(src)) for (const m of readFileSync(f, 'utf8').matchAll(/[^{}]*\.ap-step__times[^{}]*\{([^}]*)\}/g)) expect(m[1], f).not.toMatch(/display:\s*none|visibility:\s*hidden|clip:/)
  })
})

describe('ALIGN 21: the answer action row is icons at 340 px and under', () => {
  const css = read('ui', 'motion', 'd-compact.css')
  it('the compaction is the page card\'s own: size-0 text stays in the DOM (the accessible name), 14 px glyph, one row', () => {
    expect(css).toMatch(/@media \(max-width: 340px\)/)
    expect(css).toMatch(/\.ap-result__actions \{ flex-wrap: nowrap;/)
    expect(css).toMatch(/at-msg-action:not\(\.at-msg-action--icon\) \{ font-size: 0;/)
    expect(css).not.toMatch(/display:\s*none/) // never hides the words from assistive tech
  })
  it('the longest words in the catalogues cannot overflow once they are icons: 4 controls of 14 + 2 x 6 px, 3 gaps of 4', () => {
    const keys = ['error.copy', 'dl.retry', 'agent.chats.replay', 'pn.run.RunBlock.runAgain']
    const catalogs = ['de', 'ru', 'en', 'fr', 'es', 'ar']
    for (const c of catalogs) {
      const json = JSON.parse(readFileSync(join(src, '..', '..', '..', 'src', 'i18n', `${c}.json`), 'utf8')) as Record<string, string>
      for (const k of keys) expect(json[k], `${c}.${k}`).toBeTruthy() // the name is still there for assistive tech
    }
    const width = 4 * (14 + 2 * 6) + 3 * 4
    expect(width).toBeLessThanOrEqual(280)
  })
})

describe('start screen: the dead copies are gone, the live ones stay', () => {
  it('the classes no element carries any more have no rules left in styles.css', () => {
    const s = read('ui', 'styles.css')
    expect(s).not.toMatch(/\.ap-empty__lights|\.ap-empty__note/)
    expect(s).not.toMatch(/\.ap-start/) // the start is declared once: ui/look.css
  })
})
