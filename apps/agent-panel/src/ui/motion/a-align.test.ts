// SPDX-License-Identifier: AGPL-3.0-only
// ALIGN-A (13 Dec 2026): shared edges pinned at CSS level (jsdom has no layout). Each row names the audit's fault number.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const read = (f: string) => readFileSync(path.resolve(__dirname, '../..', f), 'utf8')
const design = read('ui/premium/design.css')

describe('ALIGN-A rows', () => {
  it('7: the composer note starts on the typed text (11, as the field)', () => {
    const box = read('chat/composer.css')
    expect(box).toMatch(/\.ap-composer__drop\) \{ margin: 0; padding: 4px 10px;/) // 22 Dec 2026, ONE SCALE (the founder: the agent must read as one with the browser): the field's text now starts at 10
    expect(readFileSync(path.resolve(__dirname, '../../../../../src/features/agent-ui/parts.css'), 'utf8')).toMatch(/\.au-field \{[^}]*padding: \d+px 10px/)
  })
  it('4: the byline is a 16px glyph column + 8 gap (text at +24, like every other icon row)', () => {
    expect(design).toMatch(/\.ap-byline \{ display: grid; grid-template-columns: 16px minmax\(0, 1fr\); align-items: center; column-gap: 8px/)
  })
  it('5, 9, 10, 12, 13: action row on the answer edge, sheet title on the gutter, approval picture on the text edge, lead line 15/24', () => {
    expect(design).toMatch(/\.ap-result__actions \{ margin-top: 8px; margin-inline-start: -6px/)
    expect(design).toMatch(/\.ap-sheet__head \{ padding-inline-start: var\(--ap-gutter\)/)
    expect(design).toMatch(/margin-inline: 16px auto; \}/)
    expect(design).toMatch(/p:first-child(?::not\(\.ap-md__h\))? \{ font: 400 13px\/20px/) // 22 Dec 2026, ONE SCALE (the founder: the agent must read as one with the browser): the sidebar's 13 px
  })
  it('17: Settings list items share 8px 0 / min-height 48', () => {
    for (const f of ['features/memory/memory.css', 'features/schedules/schedules.css', 'features/skills/skills.css']) expect(read(f), f).toMatch(/padding: 8px 0;( min-height: 48px)?/)
    expect(read('features/schedules/schedules.css')).toMatch(/ap-sched__item[^}]*min-height: 48px/)
    expect(read('features/skills/skills.css')).toMatch(/ap-skills__item[^}]*min-height: 48px/)
  })
})
