// SPDX-License-Identifier: AGPL-3.0-only
// 14.10 sweep: the anchored turn (min-height: the room kept for a message just sent) is a flex item of the thread's column; an explicit min-height replaces its content minimum, so a short
// pane squeezed it below its words and the answer's byline (overflow hidden) was drawn 10 px tall. jsdom has no layout: the rule is pinned; the real-window measure is in the sweep's pictures.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const sheet = readFileSync(resolve(process.cwd(), 'src', 'ui/thread.css'), 'utf8').replace(/\r\n/g, '\n')

describe('a turn in the thread', () => {
  it('never shrinks below its content, next to the anchored turn’s room', () => {
    const room = sheet.indexOf('.ap-turn[data-anchored] { justify-content: flex-end; min-height:')
    const keep = sheet.indexOf('.ap-messages > .ap-turn { flex-shrink: 0; }')
    expect(room).toBeGreaterThan(-1)
    expect(keep).toBeGreaterThan(room)
  })
})
