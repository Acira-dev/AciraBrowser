// SPDX-License-Identifier: AGPL-3.0-only
// B1410 (founder, 16 Dec 2026, picture 20): "Checked: safe to go ahead · Details" sat 24px in from the other rows of the work log, right under the checklist folded into "Worked for", so it read as a step of
// "Write the answer". A check's line (.ap-q, the quarantine renderer) in the log moves out by the rail's inset, and its own grid (icon + gap) is exactly that inset, so its icon and words land on the edges
// of the other rows (styles.css: .ap-step__icon hangs at -24px in the gutter, the words start at the list's 24px padding).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = (p: string) => readFileSync(p, 'utf8')

describe('a check line in the work log sits on the rows\' left edge', () => {
  it('moves out by the inset, and its icon column + gap equals the inset', () => {
    const design = css('src/ui/premium/design.css'), q = css('src/features/quarantine/quarantine.css'), styles = css('src/ui/styles.css')
    expect(design).toMatch(/\.app\.app \.ap-chat \.ap-log__list > \.ap-step--custom:has\(> \.ap-q\) \{ margin-inline-start: calc\(-1 \* var\(--ap-inset, 24px\)\); \}/)
    const inset = Number(styles.match(/--ap-inset:\s*(\d+)px/)![1])
    const line = q.match(/\.ap-q__line \{([^}]*)\}/)![1]!
    const icon = Number(line.match(/grid-template-columns:\s*(\d+)px/)![1]), gap = Number(line.match(/column-gap:\s*(\d+)px/)![1])
    expect(icon + gap).toBe(inset) // icon in the gutter, words on the rows' text edge
    // the other rows: icon hung out by the same inset
    expect(styles).toMatch(new RegExp(`\\.ap-log__list \\.ap-step__icon:not\\(:empty\\) \\{[^}]*left: -${inset}px`))
  })
})
