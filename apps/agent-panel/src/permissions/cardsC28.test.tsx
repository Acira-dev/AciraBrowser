// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// C28 (agent UI pass, found in the real app in German at 378 px): the name of a rule was cut ("Abo oder Wie..."). In "What it may do" a name takes as many lines as it needs and is never cut, and in a narrow panel the choice goes
// under it instead of squeezing it.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(path.resolve(__dirname, '../../../../src/features/agent-ui/parts.css'), 'utf8')
describe('C28: the name of a rule is readable', () => {
  it('it wraps and is never cut', () => {
    const rule = /\n\.au-rule__words \{([^}]*)\}/.exec(css)![1]!
    expect(rule).toMatch(/overflow-wrap: anywhere/)
    expect(rule).not.toMatch(/ellipsis|nowrap|line-clamp|overflow: hidden/)
  })
  it('a plan longer than the panel scrolls and never presses a row together ("Edit defaults in Settings" was a sliver)', () => {
    expect(css).toMatch(/\.au-plan__view > \.au-sheet \{[^}]*grid-auto-rows: max-content;/)
  })
  it('at 380 px and under the choice stands under the name', () => {
    expect(css).toMatch(/@media \(max-width: 380px\) \{ \.au-rule \{ grid-template-columns: 20px minmax\(0, 1fr\); \} \.au-rule > \.au-seg \{ grid-column: 2;/)
  })
})
