// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13c (REAL51): the work block's checklist fold, folded at the end of a task, leaves the page 300 ms after the end with the block's 10 px gap: that was one more step (-10 px) in the middle of the end. It holds no gap now: it folds and the gap goes with it.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('the folded checklist at the head of a block', () => {
  it('holds no gap of its own: its block\'s 10 px leave with it at the end of the fold, not as a step after it', () => {
    const css = readFileSync(path.join(__dirname, '../ui/premium/block-holds.css'), 'utf8')
    expect(css).toMatch(/\.ap-run > \.ap-fold\[data-folded\]\s*\{\s*margin-bottom:\s*-10px/)
    expect(css).toMatch(/\.ap-run > \.ap-fold \{ transition: grid-template-rows 260ms[^}]*margin-bottom 260ms/)
  })
})
