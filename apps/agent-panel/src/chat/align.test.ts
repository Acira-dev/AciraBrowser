// SPDX-License-Identifier: AGPL-3.0-only
// ALIGN-D: the elements that share an edge take it from the same grid (content edge, a 16 px icon column + 8 px gap = text at +24). CSS-level: the winning rules are read, not guessed.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (...p: string[]) => readFileSync(join(__dirname, '..', ...p), 'utf8')
const align = read('ui', 'motion', 'd-align.css')

describe('ALIGN-D: one grid', () => {
  it('fault 4/6: the byline is an icon row (16 px column, 8 px gap = the name at +24), the mark centred in its column', () => {
    expect(align).toMatch(/\.ap-byline \{ display: grid; grid-template-columns: 16px minmax\(0, 1fr\); column-gap: 8px;/)
    expect(align).toMatch(/\.ap-byline > :first-child:not\(span\) \{ justify-self: center; \}/)
  })
  it('fault 4/6 (same edge as the rows below): the receipt facts use the same 16 + 8 grid', () => {
    expect(read('ui', 'premium', 'design.css')).toMatch(/ap-result__fact, \.ap-used__row\) \{ display: grid; grid-template-columns: 16px minmax\(0, 1fr\); gap: 8px;/)
  })
  it('fault 5: the action row starts on the answer\'s edge (the button\'s own padding taken out)', () => {
    expect(align).toMatch(/\.ap-result__actions \{ margin-inline-start: -6px; \}/)
  })
  it('fault 13: the first line is on a 24 px line (16/20/24/28 scale)', () => {
    expect(align).toMatch(/> p:first-child(?::not\(\.ap-md__h\))? \{ font: 400 13px\/20px/) // 22 Dec 2026, ONE SCALE (the founder: the agent must read as one with the browser): the sidebar's 13 px row text
  })
  it('fault 7: the composer note and error start where the typed text starts (11, as the field)', () => {
    expect(read('chat', 'composer.css')).toMatch(/\.ap-composer__drop\) \{ margin: 0; padding: 4px 10px;/)
  })
  it('fault 9: a sheet\'s title starts on the content edge of its body', () => {
    const s = read('ui', 'styles.css')
    expect(s).toMatch(/\.ap-sheet__head \{[^}]*padding: 0 8px 0 var\(--ap-gutter\);/)
    expect(s).toMatch(/\.ap-sheet__body \{[^}]*padding: 0 var\(--ap-gutter\) 24px;/)
  })
  it('fault 16: a chat row\'s words start 12 px in, on the edge of the group\'s label, the search and New chat', () => {
    expect(read('chats', 'chats.css')).toMatch(/\.ap-chatrow__main \{[^}]*padding: 9px 12px;/)
  })
  it('fault 23: a clipped one-line title ends with an ellipsis (All chats)', () => {
    expect(read('chats', 'chats.css')).toMatch(/\.ap-allchats__title \{[^}]*text-overflow: ellipsis;/)
  })
  it('no colour, gradient or material was added by the alignment sheet', () => {
    expect(align.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/color|background|gradient|shadow|backdrop|filter/)
  })
})
