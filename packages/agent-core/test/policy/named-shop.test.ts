// SPDX-License-Identifier: AGPL-3.0-only
// "Order it on Amazon": a named well-known shop counts as the merchant in the person's request ONLY on that shop's own domains. Everything else stays
// the locked Ask (a brand word alone never opens a saved card to an unknown site).
import { describe, expect, it } from 'vitest'
import { siteInUserRequest, siteIsNamedShop } from '../../src/policy/provenance'

describe('named shops and saved cards', () => {
  it("resolves a brand word to the shop's own registrable domains", () => {
    expect(siteInUserRequest('https://www.amazon.com', ['Order the blue mug on Amazon'])).toBe(true)
    expect(siteInUserRequest('https://smile.amazon.co.uk', ['buy it from amazon please'])).toBe(true)
    expect(siteInUserRequest('https://www.amazon.de', ["Order it on Amazon's German site"])).toBe(true)
    expect(siteInUserRequest('https://www.etsy.com', ['buy a ceramic bowl on Etsy'])).toBe(true)
    expect(siteInUserRequest('https://www.bestbuy.com', ['get the Best Buy deal'])).toBe(true)
    expect(siteInUserRequest('https://store.steampowered.com', ['buy the game on Steam'])).toBe(true)
  })
  it('a lookalike or another shop never qualifies, and the brand must be named by the person', () => {
    expect(siteInUserRequest('https://amaz0n-deals.com', ['Order it on Amazon'])).toBe(false)
    expect(siteInUserRequest('https://amazon.shop-offers.test', ['Order it on Amazon'])).toBe(false)
    expect(siteInUserRequest('https://www.amazon.com.evil.test', ['Order it on Amazon'])).toBe(false)
    expect(siteInUserRequest('https://www.ebay.com', ['Order it on Amazon'])).toBe(false)
    expect(siteInUserRequest('https://www.amazon.com', ['Order the blue mug'])).toBe(false) // no brand, no domain in the request
    expect(siteInUserRequest('https://www.amazon.com', ['Order it on Amazonia'])).toBe(false) // whole word only
    expect(siteInUserRequest(undefined, ['Order it on Amazon'])).toBe(false)
  })
  it('domains written in the words and tab origins still count as before', () => {
    expect(siteInUserRequest('https://shop.example.test', ['buy at shop.example.test'])).toBe(true)
    expect(siteInUserRequest('https://shop.example.test', ['buy it'], ['https://shop.example.test'])).toBe(true)
    expect(siteInUserRequest('https://github.com', ['On GitHub, open the sponsors page'])).toBe(false)
  })
  it('siteIsNamedShop is only about the curated table', () => {
    expect(siteIsNamedShop('https://www.zalando.fr', ['Commande sur Zalando'])).toBe(true)
    expect(siteIsNamedShop('https://www.zalando.fr', [])).toBe(false)
  })
})
