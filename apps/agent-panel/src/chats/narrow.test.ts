// SPDX-License-Identifier: AGPL-3.0-only
// the founder, 24 Dec 2026 (a picture: the list took all the room and his message stood one letter per line): the chat list never stands beside a chat it squeezes, also not in the frames in which a window gets narrower and the panel has
// not heard of it yet. So the style itself holds the chat's least width, and its numbers are the same rule as the panel's own (COLUMN.minWidth). Proven live, frame by frame, by qa/agent-ui-rig/steps-realchats.cjs.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { COLUMN } from './rowWords'

const css = readFileSync(join(__dirname, 'chats.css'), 'utf8'), num = (re: RegExp): number => Number(re.exec(css)?.[1])
/** What chats.css gives the chat at a page of `w` px while the list's room is `rail`. */
const chatWidth = (w: number, rail: number, least: number): number => w - Math.min(rail, Math.max(0, w - least))

describe('the chat list and a narrow window', () => {
  const rail = num(/\[data-chats-column='open'\] \.ap-app\[data-surface='page'\] \{ --ap-rail: (\d+)px; \}/)
  const least = num(/padding-inline-start: min\(var\(--ap-rail\), max\(0px, 100vw - (\d+)px\)\);/)
  const pushed = num(/\.ap-chatcol \{[^}]*margin-inline-start: min\(0px, 100vw - (\d+)px\);/)
  it('the style and the panel follow one rule: the list has its full room from COLUMN.minWidth on, and is pushed out by what is missing below it', () => {
    expect(rail + least).toBe(COLUMN.minWidth); expect(pushed).toBe(COLUMN.minWidth)
  })
  it('however far the window has jumped, and at every moment of the list closing, the chat is as wide as the page or at least 628 px, and the list ends where the chat begins', () => {
    for (let w = 1400; w >= 300; w -= 1) for (const open of [272, 200, 90, 1, 0]) {
      expect(chatWidth(w, open, least)).toBeGreaterThanOrEqual(Math.min(w, 628))
      if (open === rail) expect(rail + Math.min(0, w - pushed)).toBeLessThanOrEqual(Math.max(0, w - chatWidth(w, open, least)))
    }
  })
  it('the room is made at the side the list stands on, also right to left, and only there', () => {
    expect(css).not.toMatch(/padding-(left|right): 2[67]\dpx/)
  })
})
