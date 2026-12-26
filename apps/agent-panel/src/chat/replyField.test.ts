// SPDX-License-Identifier: AGPL-3.0-only
// INPUT1 (founder, 14 Dec 2026: "the input field is literally edging the bottom"): the reply field under a decision. jsdom has no layout, so the rules that make it right are pinned in the sheets
// (the measured result, in the real chat at 690, 360 and 320 wide: 16 px on all four sides, the words centred, the field grows to five lines and then scrolls, is in the dsnb8 captures).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (f: string): string => readFileSync(resolve(process.cwd(), 'src', f), 'utf8').replace(/\r\n/g, '\n')
const composer = read('chat/composer.css')

describe('INPUT1: the reply field under a decision', () => {
  it('it is the box\'s own field, inside the box: it can never touch the bottom edge', () => {
    // REVIEW H14: the rule is the one under a QUESTION (an error card keeps the whole box under it)
    expect(composer).toMatch(/\.ap-ask:not\(\[data-notice\]\) \.ap-composer \{ padding: 0 6px 4px; \}/)
  })
  it('is one line only while the composer is really collapsed; a focused draft is allowed to grow', () => {
    expect(composer).not.toMatch(/\.ap-ask \.ap-composer__input \{[^}]*height: \d+px !important/)
  })
})
