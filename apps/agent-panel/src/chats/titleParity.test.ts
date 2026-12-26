// SPDX-License-Identifier: AGPL-3.0-only
// agent review: a chat's title is shortened in two places that must agree: the panel's lists and header (chats/humanTitle.ts) and the browser's own doors, the sidebar Chats section and the toolbar menu
// (desktop/agent/continue-strip.cjs). Where they differ, the same chat reads two ways. A seeded random walk over titles with cut marks, addresses and open endings.
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { humanTitle } from './humanTitle'

const require_ = createRequire(import.meta.url)
const { continueStrip } = require_('../../../../desktop/agent/continue-strip.cjs') as { continueStrip: (chats: unknown[]) => { chats: Array<{ title: string }> } }
const doorTitle = (title: string): string => continueStrip([{ id: 'x', title, updatedAt: 1, state: 'idle' }]).chats[0]!.title

let s = 987654321
const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 }
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!
const WORDS = ['Compare', 'running', 'shoes', 'the', 'and', 'of', 'to', 'a', 'on', 'Fill', 'in', 'name', 'Riley', 'Quinn', 'eggs,', 'spinach', 'prices', 'for', 'with', 'my', 'order', 'http://docs-fx.test:8080/wiki/Lyon?x=1', 'https://www.example.com/a/b', 'http://qua-fx.tes', 'Ärger', 'café', '日本語', '😀', '(draft)', '"quoted"', 'e-mail', "don't", 'it', 'is', 'was', 'then']
const ENDS = ['', '', '', '…', ' …', '...', ' ...', '…', '. ', ',', ' -']

function title(): string {
  const n = 1 + Math.floor(rnd() * 14)
  let t = Array.from({ length: n }, () => pick(WORDS)).join(' ')
  t += pick(ENDS)
  return t
}

describe('the browser\'s doors and the panel shorten a chat title the same way', () => {
  it('for 3000 random titles, whitespace aside', () => {
    const different: string[] = []
    for (let i = 0; i < 3000; i++) {
      const t = title()
      const a = humanTitle(t.replace(/\s+/g, ' ').trim())
      const b = doorTitle(t)
      if (b === 'Untitled chat' || b.endsWith('…') && b.length >= 80) continue // the door's own 80-character cut and its empty-title word are not the panel's business
      if (a !== b) different.push(`${JSON.stringify(t)}\n   panel: ${JSON.stringify(a)}\n   doors: ${JSON.stringify(b)}`)
    }
    expect(different.slice(0, 5)).toEqual([])
  })

  it('an address becomes its host in both', () => {
    expect(humanTitle('Read https://www.example.com:8443/a/b?q=1 now')).toBe('Read example.com now')
    expect(doorTitle('Read https://www.example.com:8443/a/b?q=1 now')).toBe('Read example.com now')
  })
})
