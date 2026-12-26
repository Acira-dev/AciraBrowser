// SPDX-License-Identifier: AGPL-3.0-only
// Agent UI pass, area cards, fault C16: a session row of the Audit log keeps its title readable in a narrow page.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('./audit.css', import.meta.url), 'utf8')
describe('C16: the title keeps a few words and the counts give way', () => {
  it('the row wraps and the title side keeps a minimum', () => {
    expect(css).toMatch(/\.ap-audit__session > \.lib-open \{[^}]*min-width: 9rem/)
    expect(css).toMatch(/\.ap-audit__session \.ap-audit__counts \{[^}]*text-overflow: ellipsis/)
    expect(css).toMatch(/@media \(max-width: 520px\) \{[^}]*\.ap-audit__counts \{ display: none/)
  })
})
