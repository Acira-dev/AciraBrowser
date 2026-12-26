// SPDX-License-Identifier: AGPL-3.0-only
// 14.10 sweep: a fact under the answer wraps under its words instead of being cut (German at 413 px: "Sie wurden 1 Mal gefragt: vor einem weiteren sensible..."). jsdom has no layout,
// so the rule is pinned in the sheet; the measured result on a real window is in the sweep's pictures. The lines of "What Acira used" (.ap-used) wrap the same way.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const sheet = readFileSync(resolve(process.cwd(), 'src', 'ui/premium/design.css'), 'utf8').replace(/\r\n/g, '\n')

describe('the facts under an answer', () => {
  it('wrap under their words with the icon on the first line, after the one-line rule they used to share with the page list', () => {
    const oneLine = sheet.indexOf(':is(.ap-result__facttext, .ap-used__row > :last-child) { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }')
    const wrap = sheet.indexOf('.app.app .ap-chat :is(.ap-result__facttext, .ap-used__row > :last-child) { overflow: visible; white-space: normal; text-overflow: clip; overflow-wrap: anywhere; }')
    expect(oneLine).toBeGreaterThan(-1)
    expect(wrap).toBeGreaterThan(oneLine)
    expect(sheet).toContain('.app.app .ap-chat :is(.ap-result__fact, .ap-used__row) { align-items: start; }')
  })
})
