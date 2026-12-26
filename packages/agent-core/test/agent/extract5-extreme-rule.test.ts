// SPDX-License-Identifier: AGPL-3.0-only
// EXTRACT5 (real finding REAL31): asked for the cheapest wireless mouse, the agent read the first page of an UNSORTED search result and answered $13.99; sorted by "Lowest price" the same shop shows $6.00, $9.95, $9.99.
// A method fault, not an extraction fault: for a question about an extreme in a list with more entries than were read, use the page's own sort or filter first, or name the limit in the answer. The rule is plain
// guidance in the lead prompt (no shop name, no word list: the model understands the question itself).
import { describe, expect, it } from 'vitest'
import { buildSystemPrompt } from '../../src/agent'

const NOW = '2026-12-10T12:00:00Z'
const FULL = "A question about an extreme (the cheapest, newest, best rated, largest) in a list that has more entries than you read: first use the page's own sort or filter for it, then read. If the page offers none, name the limit in the answer (\"among the 36 products on the first page\") and never call what you saw the overall extreme."
const COMPACT = "The cheapest, newest, best rated or largest in a list with more entries than you read? Use the page's own sort or filter first; if there is none, name the limit in the answer (\"among the 36 products on the first page\")."
const count = (text: string, part: string): number => text.split(part).length - 1

describe('EXTRACT5: an extreme in a list longer than what was read (the lead prompt)', () => {
  it('the full prompt carries the rule once, for the lead and for a helper', () => {
    for (const ctx of [{ now: NOW }, { now: NOW, runKind: 'worker' }]) expect(count(buildSystemPrompt(ctx as never), FULL)).toBe(1)
  })

  it('the compact prompt carries the short form once', () => {
    for (const ctx of [{ now: NOW, compact: true }, { now: NOW, compact: true, runKind: 'worker' }]) {
      const p = buildSystemPrompt(ctx as never)
      expect(count(p, COMPACT)).toBe(1)
      expect(p).not.toContain(FULL)
    }
  })

  it('a chat-only prompt (no browsing) does not carry it', () => {
    expect(buildSystemPrompt({ now: NOW, mode: 'chat' } as never)).not.toContain('own sort or filter')
  })

  it('no shop, site or per-language word list is in the rule', () => {
    for (const s of [FULL, COMPACT]) expect(s).not.toMatch(/amazon|walmart|ebay|\.com|prix|precio|billig|günstig/i)
  })
})
