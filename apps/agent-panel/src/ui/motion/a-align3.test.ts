// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-A3 item 3 (ALIGN 18, 23): a fold's chevron on the shared right edge; a "needs you" reason wraps (a security sentence is never cut); replay words end in an ellipsis with the full text in title.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
const read = (f: string) => readFileSync(path.resolve(__dirname, '../..', f), 'utf8')
describe('ALIGN 18 / 23', () => {
  it('18: no summary padding on the right, the chevron box overhang taken back (12 + 6)', () => {
    const css = read('settings/settings.css')
    expect(css).toMatch(/\.ap-fold-sum \{ padding-inline-end: 0; \}/)
    // RULED 14 Dec 2026 (D7, SMOOTH 30 re-measured on the real build: -6 overhung the switches by 12): the glyph's margin is now +6
    expect(css).toMatch(/\.ap-fold-sum > \.st-fold-chevron \{ margin-inline-end: 6px;/)
  })
  it('23: a "needs you" row wraps its words and its note (the shared row: whole words, never cut)', () => {
    const css = read('../../../src/features/agent-ui/parts.css')
    expect(css.split('\n').find(l => l.startsWith('.au-item__note {'))).toMatch(/white-space: normal/)
    expect(read('chats/NeedsYouBanner.tsx')).toMatch(/<Item key=\{id\} className="ap-needs__row"/)
  })
  it('23: replay row words, note and title end in an ellipsis; the row words carry the full text in title', () => {
    const css = read('features/replay/replay.css')
    for (const sel of ['.rp-row-text', '.rp-row-note', '.rp-title']) expect(css.split('\n').find(l => l.startsWith(sel + ' {')), sel).toMatch(/text-overflow: ellipsis/)
    expect(read('features/replay/ReplayView.tsx')).toMatch(/className="rp-row-text" title=\{row\.words\}/)
  })
})
