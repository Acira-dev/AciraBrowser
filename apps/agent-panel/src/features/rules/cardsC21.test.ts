// SPDX-License-Identifier: AGPL-3.0-only
// Agent UI pass, area cards, fault C21 (from the settings area's F15): the Rules page's decision pickers share one column and one right edge, and "Reset to defaults" is a button.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('./rules.css', import.meta.url), 'utf8')
const tsx = readFileSync(new URL('./RulesSettings.tsx', import.meta.url), 'utf8')
describe('C21: the Rules page pickers and its reset button', () => {
  it('every picker fills the same column, its word at the start and its arrow at the end', () => {
    expect(css).toMatch(/general-row"\] \{[^}]*grid-template-columns: minmax\(0, 1fr\) max\(104px, calc\(var\(--rl-word, 5ch\) \+ 42px\)\)/)
    expect(css).toMatch(/\.rl-menu__trigger \{[^}]*justify-content: space-between[^}]*width: 100%/)
  })
  it('the Settings page does not pin the picker to 72 px', () => { expect(readFileSync(new URL('../../settings/settings.css', import.meta.url), 'utf8')).toMatch(/\.ap-settings \.rl-menu__trigger \{ width: 100%/) })
  it('"Reset to defaults" has the button look', () => { expect(tsx).toMatch(/acira-button acira-button-secondary rl-reset/) })
})
