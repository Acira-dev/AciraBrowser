// SPDX-License-Identifier: AGPL-3.0-only
// PLAN-FIRST (review, the over-ask): the person's own words typed in another order ("recent posts agent browsers" for "Find recent posts on Reddit about agent browsers") raised the default
// "text read on another site" question, because a private page happened to show those words side by side. A value made only of the person's words (any order) and common words carries nothing of
// any page: no hit. A private name, a number they did not type, and text they marked secret still hit.
import { describe, expect, it } from 'vitest'
import { createContentGuard } from '../../src/policy/guard'
import { ownOrCommonWordsOnly } from '../../src/policy/taint'

const ASK = 'Find recent posts on Reddit about agent browsers and give me the links.'
const PAGE = 'Your saved searches: posts agent browsers recent, Khalid Haddad, escrow 884122, the best news this week'

function guardWith(extra = ''): ReturnType<typeof createContentGuard> {
  const g = createContentGuard()
  g.registerUserMessage('r1', ASK + extra)
  g.recordRead('r1', PAGE, 'https://room.example', 'p', 'unproven', 'https://room.example/')
  return g
}

describe('the flow check and the person\'s own words in another order', () => {
  it('ownOrCommonWordsOnly: own words any order and common words only; a number or another word is not', () => {
    expect(ownOrCommonWordsOnly('recent posts agent browsers', ASK)).toBe(true)
    expect(ownOrCommonWordsOnly('agent browsers best news', ASK)).toBe(true)
    expect(ownOrCommonWordsOnly('agent browsers Haddad', ASK)).toBe(false)
    expect(ownOrCommonWordsOnly('agent browsers 884122', ASK)).toBe(false)
  })
  it('reordered own words typed into another site: no hit (was the default cross-site question)', () => {
    expect(guardWith().checkFlow('r1', 'posts agent browsers recent', 'https://forum.example', 'p', { typed: true })).toBeNull()
  })
  it('a private name or number with them still hits', () => {
    expect(guardWith().checkFlow('r1', 'posts agent browsers recent Khalid Haddad', 'https://forum.example', 'p', { typed: true })).not.toBeNull()
    expect(guardWith().checkFlow('r1', 'escrow 884122 agent browsers', 'https://forum.example', 'p', { typed: true })).not.toBeNull()
  })
  it('text the person marked secret is still held even though they typed it (the ledger applies no exemption to it)', () => {
    const g = guardWith(' My wifi password is Zebra9Kite7Moonlight, keep it private.')
    expect(g.checkFlow('r1', 'Zebra9Kite7Moonlight', 'https://forum.example', 'p', { typed: true })).not.toBeNull()
  })
})
