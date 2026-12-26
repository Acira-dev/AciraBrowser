// SPDX-License-Identifier: AGPL-3.0-only
// 24 Dec 2026: the plan often opens in the box while the start is still leaving. The chat rides up with the box; the leaving start gets the same ride backwards, on the same clock, so on screen it stays where it stood.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = (p: string) => readFileSync(join(__dirname, p), 'utf8')
describe('the leaving start', () => {
  it('takes the chat\'s ride backwards, with the same time and curve', () => {
    const box = src('Box.tsx'), ride = box.match(/lane\.animate\(\[\{ transform: `translateY\(\$\{start\}px\)` \}, \{ transform: `translateY\(\$\{to\}px\)` \}\], \{ \.\.\.ride, id: 'lift' \}\)/)
    expect(ride).not.toBeNull()
    expect(box).toContain("left?.animate([{ translate: `0 ${-start}px` }, { translate: `0 ${-to}px` }], { ...ride, id: 'stay' })")
    expect(src('ChatView.tsx')).toContain('ap-chat--ghost')
  })
})
