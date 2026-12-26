// SPDX-License-Identifier: AGPL-3.0-only
// END1 (founder, 16 Dec 2026): the end of a finished conversation rests clear of the thread's bottom fade, and the checklist of a finished task folds into its "Worked for" row.
// jsdom has no layout: the geometry is a real-panel measurement (GUARD/end1/measure-before.json, measure-after.json: the row's bottom against the fade's top at 372 / 474 / 640 wide, 801 / 961 high); these tests hold the rules that produce it.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = (f: string): string => readFileSync(resolve(__dirname, '..', 'ui', f), 'utf8').replace(/\r\n/g, '\n')

describe('END1 1: the newest turn never shrinks under its own content', () => {
  it('the anchored turn is a flex item that keeps its content: flex none, so the thread\'s bottom padding is always after the row of actions', () => {
    expect(css('thread.css')).toMatch(/\.ap-turn\[data-anchored\] \{ flex: none; \}/)
    // the explicit min-height that made the item shrinkable is still the room rule
    expect(css('thread.css')).toMatch(/\.ap-turn\[data-anchored\] \{ justify-content: flex-end; min-height: calc\(var\(--ap-room, 0px\) - 56px - var\(--ap-peek, 0px\)\); \}/)
  })
  it('the thread ends 28 above the box, whatever the box holds (the box lies over the chat and says how high it is: --au-dock)', () => {
    expect(css('look.css')).toMatch(/\.ap-chat:not\(\[data-empty\]\) \.ap-messages \{ padding-bottom: calc\(28px \+ var\(--au-dock, 0px\)\); \}/)
  })
})

describe('ENDROWS: the fold rows of a finished task are one group', () => {
  it('an empty part of the run takes no gap of its own (it was a second 10px before "Rules for this task")', () => {
    expect(css('thread.css')).toMatch(/\.app\.app \.ap-chat \.ap-run > :empty \{ display: none; \}/)
  })
  it('the line of "Tabs used" and the line of the steps are one shape: the same rule gives both their icon, gap and height', () => {
    expect(css('look.css')).toMatch(/:is\(\.ap-log__toggle, \.ap-pagesused__toggle\) \{ display: flex; align-items: center; gap: 8px;/) // 22 Dec 2026, ONE SCALE (the founder: the agent must read as one with the browser): the sidebar's row gap
  })
})
