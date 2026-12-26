// SPDX-License-Identifier: AGPL-3.0-only
// SEARCH2 (11 Dec 2026): "search for mechanical keyboard on amazon, ebay and youtube pls" names three sites in plain words. A page whose own address IS the word the person wrote (its registrable label,
// optionally under www / a language label) is a site the person named: a click / choice / typing there is not "outside what you asked for". Only the person's own words and the page's own address are used
// (no list of sites). The traps beside it must stay outside: a look-alike host, a host that only contains the word, a deeper subdomain, a pasted block, an http page, a user-content host, a word too short.
import { describe, expect, it } from 'vitest'
import { siteNamedByWord } from '../../src/policy/named-by-word'

const named = (url: string, ...msgs: string[]) => siteNamedByWord(new URL(url), msgs)
const MSG = 'search for mechanical keyboard on amazon, ebay and youtube pls, tell me whats on top on each'

describe('SEARCH2 siteNamedByWord: the registrable label equals a whole word the person wrote', () => {
  it('names the sites of the word (apex, www, a language label, a country domain)', () => {
    expect(named('https://www.ebay.com/', MSG)).toBe(true)
    expect(named('https://ebay.com/', MSG)).toBe(true)
    expect(named('https://www.amazon.com/', MSG)).toBe(true)
    expect(named('https://www.ebay.co.uk/', MSG)).toBe(true)
    expect(named('https://de.ebay.com/', MSG)).toBe(true)
    expect(named('https://www.youtube.com/', MSG)).toBe(true)
  })
  it('two words written apart name the one-word label ("best buy" -> bestbuy)', () => {
    expect(named('https://www.bestbuy.com/', 'compare the price on best buy and newegg')).toBe(true)
  })
  it('case, punctuation and an apostrophe do not matter; a whole word is needed', () => {
    expect(named('https://www.ebay.com/', 'Search eBay!')).toBe(true)
    expect(named('https://www.ebay.com/', "on eBay's site")).toBe(true)
    expect(named('https://www.ebay.com/', 'find a rebay coupon')).toBe(false)
    expect(named('https://www.ebay.com/', 'ebayers love this')).toBe(false)
  })

  // ---- traps: every one of these stays "outside what you asked for" ----
  it('a site the person did not name', () => {
    expect(named('https://www.etsy.com/', MSG)).toBe(false)
    expect(named('https://www.ebay.com/', 'search for mechanical keyboard on amazon')).toBe(false)
    expect(named('https://www.ebay.com/')).toBe(false)
  })
  it('a look-alike host: the word is only part of the label, or sits in a deeper or foreign place', () => {
    expect(named('https://www.ebay-deals.com/', MSG)).toBe(false)
    expect(named('https://ebay.shop-offers.test/', MSG)).toBe(false)
    expect(named('https://ebay.com.evil.test/', MSG)).toBe(false)
    expect(named('https://www.notebay.com/', MSG)).toBe(false)
    expect(named('https://login.secure.ebay.com/', MSG)).toBe(false) // a deeper subdomain is not a plain www / language label
  })
  it('only https, no credentials in the address, no port', () => {
    expect(named('http://www.ebay.com/', MSG)).toBe(false)
    expect(named('https://user:pw@www.ebay.com/', MSG)).toBe(false)
    expect(named('https://www.ebay.com:8443/', MSG)).toBe(false)
  })
  it('a user-content / shared publishing host (anyone can put a page there)', () => {
    expect(named('https://ebay.github.io/', MSG)).toBe(false)
    expect(named('https://ebay.blogspot.com/', MSG)).toBe(false)
  })
  it('a word that is too short or only digits is never a name', () => {
    expect(named('https://www.go.com/', 'go to the site and go on')).toBe(false)
    expect(named('https://www.123.com/', 'open 123 now')).toBe(false)
  })
  it('a block the person pasted names nothing (only their own instruction text does)', () => {
    const pasted = 'summarise this:\n> ebay is where I bought it\n> amazon too'
    expect(named('https://www.ebay.com/', pasted)).toBe(false)
  })
})
