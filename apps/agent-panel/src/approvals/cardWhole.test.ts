// SPDX-License-Identifier: AGPL-3.0-only
// 24 Dec 2026: what a card must never lose by its styles. Seen in the four cards no rig had drawn before: a step that acts as another account showed only that account's letter, and a card taller than half the panel
// was squeezed into its slot, so its question was cut away at the top with nothing to scroll back to it.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('./askCard.css', import.meta.url), 'utf8')
const body = (selector: string): string => { const at = css.indexOf(`${selector} {`); return at < 0 ? '' : css.slice(at, css.indexOf('}', at)) }

describe('a card shows all of what it asks', () => {
  it('names the account a step acts as, not only its letter', () => {
    expect(body('#root.app .ac .ac-detail > .ap-badge :is(.ap-badge__name, .ap-badge__acting)')).toMatch(/display: inline;/)
  })
  // 24 Dec, seen at 320 in German and Russian: the answers lay half under the slot's fade, and long words broke into three lines or stood wider than their key
  it('taller than its slot: its words scroll, from the question on, and its answers stand under them', () => {
    expect(body('#root.app .ap-pinned > .ac > .ac-layer > .ac-words')).toMatch(/min-height: 0;.*overflow-y: auto;/s)
    expect(body('#root.app .ap-pinned > .ac > .ac-layer > .ac-end')).toMatch(/flex: none;/)
    const card = readFileSync(new URL('./AskCard.tsx', import.meta.url), 'utf8')
    expect(card).toMatch(/<div className="ac-words">\s*\{\(title \|\| line\) && \(\s*<div className="au-ask">/)
    expect(card).toMatch(/<div className="ac-end">\s*\{keys && <div className="au-keys">/)
    expect(card.indexOf('className="ac-detail"')).toBeLessThan(card.indexOf('className="ac-end"'))
  })
  it('puts two answers one over the other when their words do not fit side by side', () => {
    expect(body('#root.app .ac .au-keys')).toMatch(/flex-wrap: wrap-reverse;/)
    expect(body('#root.app .ac .au-keys > .au-key')).toMatch(/min-width: fit-content; max-width: 100%;/)
  })
})
