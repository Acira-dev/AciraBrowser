// SPDX-License-Identifier: AGPL-3.0-only
// SPEED1 part 3 (real shop runs: a helper opened 24 product pages after the results page was already sorted by price; its model turns were the largest part of its time): the helper is told to compare
// what the results page already shows (name and price) and to open only the few best candidates to PROVE the price on the item's own page, then to stop as soon as the answer is proven.
// The price still has to be read on a page (the earlier line "a number you did not read there is a guess" is kept); nothing here names a shop, a vendor or a word list.
import { describe, expect, it } from 'vitest'
import { buildSystemPrompt } from '../../src/agent/prompt'

describe('SPEED1 the helper\'s brief: prove the price on the few best candidates, then stop', () => {
  const p = buildSystemPrompt({ runKind: 'worker', workerBrief: 'Find the lowest price of the skillet at the depot shop' } as never)
  it('says to compare on the results page, open only the few best candidates, read the price there and stop once it is proven', () => {
    expect(p).toContain("When the results page already shows each item's name and price, compare them there and open only the few best candidates to prove the price on the item's own page (read the price there)")
    expect(p).toContain('stop as soon as the answer is proven and give it: do not open the rest, and do not open an address you already read.')
  })
  it('PAGES1: for a comparison it takes name, price, rating and link from the results page, opens the 2 best candidates (3 at most), passes the rows as listed, and never calls a list price confirmed; every page only when asked (all=true)', () => {
    expect(p).toContain("first take each item's name, price, rating and link from the results page you already have (read or extract that page), sort there")
    expect(p).toContain('only the 2 best candidates, 3 at most, to confirm the price on their own pages, passing the rows you took as listed')
    expect(p).toContain('extract opens at most 3 pages for one comparison and names the addresses it did not open')
    expect(p).toContain("'price from the results list', never confirmed")
    expect(p).toContain('Open every page (extract with all=true, one after the other) only when the person asked for many or every page')
    const added = p.slice(p.indexOf('For cheapest, best rated or compare'), p.indexOf('Each step you take costs'))
    expect(added.length).toBeGreaterThan(300)
    expect(/walmart|target|depot|amazon|ebay|\.com/i.test(added)).toBe(false)
  })
  it('asks for the independent calls and the bookkeeping in the same step as the next page action (a step is a model turn of 4 to 9 s in the real runs)', () => {
    expect(p).toContain('put calls that do not depend on each other (several greps, set_progress, track, note) in the SAME step as your next page action, never a step of their own.')
  })
  it('keeps the proof rule: a price is only what the page said', () => {
    expect(p).toContain('a number you did not read there is a guess')
    expect(p).toContain('READ the page that has the answer')
  })
  it('the lead\'s own prompt does not carry it, and the wording names no shop', () => {
    expect(buildSystemPrompt({} as never)).not.toContain('open only the few best candidates')
    const added = p.slice(p.indexOf('When the results page already shows'), p.indexOf('already read.') + 'already read.'.length)
    expect(added.length).toBeGreaterThan(100)
    expect(/walmart|target|depot|amazon|ebay|\.com/i.test(added)).toBe(false)
  })
})
