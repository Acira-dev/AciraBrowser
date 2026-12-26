// SPDX-License-Identifier: AGPL-3.0-only
// ui1 (tester's night round): jsdom cannot measure layout, so the real widths are measured in headless Chromium (.scratch/builders/GUARD/ui1-shots/measure.mjs
// over /cards99.html at 320 / 373 / 474 / 700 px, 13 languages); this guards the CSS those measurements rest on so it cannot come back:
//   - a question card's answers are never shrunk below their label ("Allow for this sit"): whole buttons, the row wraps
//   - the composer row's clip never cuts a keyboard focus ring (the blue sliver beside the model chip)
//   - the card's kicker / where-line / fact labels keep their words (wrap), never an ellipsis without a title
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(path.resolve(__dirname, 'premium', 'design.css'), 'utf8')
const rule = (selector: string) => {
  const at = css.lastIndexOf(selector + ' {')
  expect(at, selector).toBeGreaterThanOrEqual(0)
  return css.slice(at, css.indexOf('}', at))
}

describe('ui1 card fit', () => {
  it('the question card answers wrap whole instead of shrinking', () => {
    expect(rule('.app.app .ap-ask .ap-approval .op-review-actions')).toContain('flex-wrap: wrap')
    const btn = rule('.app.app .ap-ask .ap-approval .op-review-actions > .acira-btn')
    expect(btn).toContain('flex: 0 0 auto')
    expect(btn).not.toMatch(/flex: 0 1/)
    expect(rule('.app.app .ap-ask .ap-approval .op-review-actions > .ap-approval__more')).toContain('flex: 0 0 auto')
  })
  it('the queue under the box draws focus rings inside its clipped rows', () => {
    expect(readFileSync(path.join(__dirname, '../chat/composer.css'), 'utf8')).toMatch(/:is\(\.ap-queue__send, \.ap-queue__btn\):focus-visible \{[^}]*outline-offset: -2px/)
  })
  it('kicker, where-line and fact labels wrap rather than cut', () => {
    const body = rule('.app.app .ap-ask .ap-approval :is(.op-review-kicker, .ap-approval__where, .ap-fact__label)')
    expect(body).toContain('white-space: normal')
    expect(body).not.toContain('text-overflow: ellipsis')
  })
  it('account / lease / consent cards wrap their answers', () => {
    expect(rule('.app.app .ap-dcard :is(.ap-consent__actions, .ap-card__foot)')).toContain('flex-wrap: wrap')
  })
})
