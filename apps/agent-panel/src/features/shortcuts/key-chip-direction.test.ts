// SPDX-License-Identifier: AGPL-3.0-only
// UI pass (settings area): in a right-to-left language the key chips read "Cmd+Shift+." as ".+Cmd+Shift" and "Cmd+/" as "/+Cmd". A key combination is always left to right.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('shortcut chips', () => {
  it('every key chip in Help & shortcuts is left to right', () => {
    const src = readFileSync(path.resolve(__dirname, 'QuickAskSection.tsx'), 'utf8')
    const chips = src.match(/<span className="st-kbd"[^>]*>/g) ?? []
    expect(chips.length).toBeGreaterThan(0)
    for (const chip of chips) expect(chip).toContain('dir="ltr"')
  })
})
