// SPDX-License-Identifier: AGPL-3.0-only
// DSNB8 P9 / P10: jsdom has no layout, so the rules are pinned in the sheet (the measured result, 360 and 320 wide, dark and light, en / de / fr, is in the dsnb8 captures: no link under 24 px of hit area,
// the stopped line's next step hangs under its words).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (f: string): string => readFileSync(resolve(process.cwd(), 'src', f), 'utf8').replace(/\r\n/g, '\n')
const sheet = read('ui/premium/dsnb8.css')

describe('DSNB8 P9: a link reaches 24 px', () => {
  it('the account links grow their hit area (4 px above and below, the look unchanged); the sheet is loaded by the panel', () => {
    expect(sheet).toMatch(/\.app \.ap-acc-link \{ position: relative; \}/)
    expect(sheet).toMatch(/\.app \.ap-acc-link::after \{ content: ''; position: absolute; inset: -4px 0; \}/)
    expect(read('main.tsx')).toMatch(/dsnb8\.css/)
  })
  it('the helper Stop (20 wide) gets 2 px at each side', () => { expect(sheet).toMatch(/\.ap-helpers__stop::after \{ inset: -4px -2px; \}/) })
})

describe('DSNB8 P10: how a run ended', () => {
  it('the next step wraps under the words (hanging indent) with a 2 px row gap, the stop mark hangs in the margin', () => {
    expect(sheet).toMatch(/\.ap-endline:not\(\.ap-endline--paused\) \{ padding-inline-start: 24px; row-gap: 2px; \}/)
    expect(sheet).toMatch(/\.ap-endline:not\(\.ap-endline--paused\) > \.ap-stopmark \{ margin-inline-start: -24px;/)
  })
})

