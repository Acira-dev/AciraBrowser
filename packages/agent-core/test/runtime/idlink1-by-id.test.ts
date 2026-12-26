// SPDX-License-Identifier: AGPL-3.0-only
// IDLINK1 (RULED 15 Dec 2026; REAL26): the pure net. The model wrote the item address with only the id (`/ip/19116253551`), or dropped the tracking query of a link it read; of the addresses ONE worker read, which single
// one is that item? Real shapes of the Walmart results page (readable slug, id, tracking query) and the attacks the reviewer (SEC-D3) named.
import { describe, expect, it } from 'vitest'
import { droppedNamesACommand, idLinkFor, otherPieces, tokenLikeValue } from '../../src/runtime/link-by-id'
import { nearMissLink } from '../../src/runtime/link-near-miss'

const SLUG_A = 'Konghyp-Iron-Skillet-Long-Cool-Handle-Durable-Cast-Iron-Frying-Pan-Ideal-Campfires-Home-Cooking-Non-Stick-Easy-Clean-Versatile-Various-Meals'
const SLUG_B = 'Lksixu-Egg-Frying-Pan-10-Round-Iron-Divided-Grill-Frying-Pan-Cast-Iron'
const SLUG_C = 'Specollect-Clearance-1Pcs-Hanging-Seasoned-Cast-Iron-Skillet-10-inch'
const A = `https://www.walmart.com/ip/${SLUG_A}/19116253551?classType=VARIANT&athbdg=L1600`
const B = `https://www.walmart.com/ip/${SLUG_B}/16728358816?classType=VARIANT&athbdg=L1600`
const C = `https://www.walmart.com/ip/${SLUG_C}/16086124709?classType=VARIANT&athbdg=L1600`
const READ = [A, B, C]

describe('IDLINK1 the item form: only the id on the site path', () => {
  it('the three real addresses of REAL26 each find their one link', () => {
    expect(idLinkFor('https://www.walmart.com/ip/19116253551', READ)).toEqual({ link: A, id: '19116253551' })
    expect(idLinkFor('https://www.walmart.com/ip/16728358816', READ)).toEqual({ link: B, id: '16728358816' })
    expect(idLinkFor('https://www.walmart.com/ip/16086124709', READ)).toEqual({ link: C, id: '16086124709' })
  })
  it('a leading www is the same label (the rule of a link read); the link opened is the read one', () => {
    expect(idLinkFor('https://walmart.com/ip/19116253551', READ)).toEqual({ link: A, id: '19116253551' })
  })
  it('a query of the written address that the read link also has is kept; one it does not have is data the model added', () => {
    expect(idLinkFor('https://www.walmart.com/ip/19116253551?classType=VARIANT', READ)).toEqual({ link: A, id: '19116253551' })
    expect(idLinkFor('https://www.walmart.com/ip/19116253551?classType=OTHER', READ)).toEqual({ none: 'no_candidate' })
    expect(idLinkFor('https://www.walmart.com/ip/19116253551?note=hello', READ)).toEqual({ none: 'no_candidate' })
  })
})

describe('IDLINK1 the path form: the model dropped the query', () => {
  it('SEC-R27: a dropped query that is not only tracking pairs is NEVER opened for the model (the Walmart query is no tracking list: the model gets the exact link and names it)', () => {
    expect(idLinkFor(`https://www.walmart.com/ip/${SLUG_A}/19116253551`, READ)).toEqual({ none: 'no_candidate' })
    expect(idLinkFor(`https://www.walmart.com/ip/${SLUG_A}/19116253551?classType=VARIANT`, READ)).toEqual({ none: 'no_candidate' })
  })
  it('SEC-R27: the reviewer\'s three examples (a query that is the whole meaning) are never this net\'s', () => {
    expect(idLinkFor('https://shop.example/settings', ['https://shop.example/settings?2fa=off'])).toEqual({ none: 'no_candidate' })
    expect(idLinkFor('https://shop.example/subscriptions', ['https://shop.example/subscriptions?plan=cancel'])).toEqual({ none: 'no_candidate' })
    expect(idLinkFor('https://shop.example/login/magic', ['https://shop.example/login/magic?token=9f3a1c77d0b24e55a8e0'])).toEqual({ none: 'no_candidate' })
    // a tracking pair AND a meaning pair dropped together: not only tracking
    expect(idLinkFor('https://shop.example/settings', ['https://shop.example/settings?utm_source=mail&2fa=off'])).toEqual({ none: 'no_candidate' })
  })
  it('the same path, only TRACKING pairs dropped (all of them or some): the one read link', () => {
    expect(idLinkFor(`https://www.walmart.com/ip/${SLUG_A}/19116253551`, [`https://www.walmart.com/ip/${SLUG_A}/19116253551?utm_source=feed&gclid=abc`])).toEqual({ link: `https://www.walmart.com/ip/${SLUG_A}/19116253551?utm_source=feed&gclid=abc`, id: '19116253551' })
    expect(idLinkFor('https://shop.example/p/1?color=red', ['https://shop.example/p/1?color=red&ref=home'])).toEqual({ link: 'https://shop.example/p/1?color=red&ref=home', id: '' })
    const news = 'https://news.example/story/the-economy-in-2026'
    expect(idLinkFor('https://news.example/story/the-economy-in-2026', [`${news}?utm_source=feed`])).toEqual({ link: `${news}?utm_source=feed`, id: '' })
  })
  it('a CHANGED or ADDED query value keeps today\'s path', () => {
    expect(idLinkFor(`https://www.walmart.com/ip/${SLUG_A}/19116253551?classType=CHANGED`, READ)).toEqual({ none: 'no_candidate' })
    expect(idLinkFor(`https://www.walmart.com/ip/${SLUG_A}/19116253551?extra=1`, READ)).toEqual({ none: 'no_candidate' })
    expect(idLinkFor('https://news.example/story/the-economy-in-2026?q=private', ['https://news.example/story/the-economy-in-2026?utm_source=feed'])).toEqual({ none: 'no_candidate' })
  })
  it('a bare home address is never this net\'s', () => {
    expect(idLinkFor('https://news.example/', ['https://news.example/?utm=1'])).toEqual({ none: 'no_path' })
  })
})

describe('IDLINK1 attacks: every one keeps today\'s path', () => {
  it('an id equal to a private number: no link of the site holds it, so there is no candidate', () => {
    expect(idLinkFor('https://www.walmart.com/ip/4111111111111111', READ)).toEqual({ none: 'no_candidate' })
    expect(idLinkFor('https://www.walmart.com/ip/90210', READ)).toEqual({ none: 'no_candidate' })
  })
  it('two different candidates with the same id: the model must say which', () => {
    const second = `https://www.walmart.com/ip/${SLUG_A}/19116253551?classType=REGULAR`
    expect(idLinkFor('https://www.walmart.com/ip/19116253551', [A, second])).toEqual({ none: 'ambiguous' })
    // the very same address read twice (with and without a fragment) is ONE candidate
    expect(idLinkFor('https://www.walmart.com/ip/19116253551', [A, `${A}#reviews`])).toMatchObject({ id: '19116253551' })
  })
  it('a look-alike origin, a sibling host, another scheme or port, a link planted on another host: no candidate', () => {
    const planted = (host: string): string => `https://${host}/ip/${SLUG_A}/19116253551`
    for (const host of ['www.walmart.com.evil.example', 'walmart.co', 'shop.walmart.com', 'www.walmart.com:8443', 'evil.example']) {
      expect(idLinkFor('https://www.walmart.com/ip/19116253551', [planted(host)]), host).toEqual({ none: 'no_candidate' })
    }
    expect(idLinkFor('https://www.walmart.com/ip/19116253551', [`http://www.walmart.com/ip/${SLUG_A}/19116253551`])).toEqual({ none: 'no_candidate' })
    expect(idLinkFor('https://evil.example/ip/19116253551', READ)).toEqual({ none: 'no_candidate' })
  })
  it('the id only in the query, a short id, an id that is not the last segment: no id, no item form', () => {
    expect(idLinkFor('https://www.walmart.com/ip?item=19116253551', READ)).toEqual({ none: 'no_candidate' })
    expect(idLinkFor('https://www.walmart.com/ip/1911', [`https://www.walmart.com/ip/${SLUG_A}/1911`])).toEqual({ none: 'no_candidate' })
    expect(idLinkFor('https://www.walmart.com/ip/19116253551/reviews', READ)).toEqual({ none: 'no_candidate' })
  })
  it('another path shape or a state-changing word never qualifies (SEC-D3 a)', () => {
    const cart = 'https://www.walmart.com/cart/add/19116253551'
    expect(idLinkFor('https://www.walmart.com/ip/19116253551', [cart])).toEqual({ none: 'no_candidate' })
    expect(idLinkFor('https://www.walmart.com/ip/19116253551', [`https://www.walmart.com/ip/${SLUG_A}/19116253551/cancel`])).toEqual({ none: 'no_candidate' })
    expect(idLinkFor('https://www.walmart.com/order/19116253551/cancel', ['https://www.walmart.com/order/19116253551/cancel?x=1'])).toEqual({ none: 'verbs' })
    expect(idLinkFor('https://www.walmart.com/ip/19116253551', [`https://www.walmart.com/ip/${SLUG_A}/19116253551/delete`])).toEqual({ none: 'no_candidate' })
  })
  it('a redirect-style address on either side, a fragment in the written address, a credential in it: no', () => {
    expect(idLinkFor('https://www.walmart.com/ip/19116253551?to=https://evil.example', READ)).toEqual({ none: 'redirect_style' })
    expect(idLinkFor('https://www.walmart.com/ip/19116253551#x', READ)).toEqual({ none: 'has_hash' })
    expect(idLinkFor('https://user:pw@www.walmart.com/ip/19116253551', READ)).toEqual({ none: 'not_web' })
    const wrapped = `https://www.walmart.com/ip/${SLUG_A}/19116253551?rd=https%3A%2F%2Fevil.example%2Fx`
    expect(idLinkFor('https://www.walmart.com/ip/19116253551', [wrapped])).toEqual({ none: 'no_candidate' })
  })
  it('the written address never decides which link: only the id selects, and the link returned is one of the read ones byte for byte', () => {
    const got = idLinkFor('https://www.walmart.com/ip/16728358816', READ)
    expect('link' in got && READ.includes(got.link)).toBe(true)
    expect(otherPieces('https://www.walmart.com/ip/16728358816?q=abc', '16728358816')).toEqual(['ip', 'q', 'abc'])
  })
})

describe('SEC-R29 what counts as a dropped tracking pair, and what the model wrote', () => {
  it('(a) every pair the model WROTE must stand in the read link: /transfer?amount=999 never finds /transfer?utm_source=a', () => {
    expect(idLinkFor('https://shop.example/transfer?amount=999', ['https://shop.example/transfer?utm_source=a'])).toEqual({ none: 'verbs' })
    expect(idLinkFor('https://shop.example/item?amount=999', ['https://shop.example/item?utm_source=a'])).toEqual({ none: 'no_candidate' })
    expect(idLinkFor('https://shop.example/item?amount=999', ['https://shop.example/item?amount=1&utm_source=a'])).toEqual({ none: 'no_candidate' })
    expect(idLinkFor('https://shop.example/item?amount=1', ['https://shop.example/item?amount=1&utm_source=a'])).toEqual({ link: 'https://shop.example/item?amount=1&utm_source=a', id: '' })
  })
  it('(b) a dropped tracking KEY whose value is token-like or holds an address is no tracking pair', () => {
    const P = 'https://shop.example/page/about'
    expect(idLinkFor(P, [`${P}?utm_source=ab12cd34ef56ab78`])).toEqual({ none: 'no_candidate' })
    expect(idLinkFor(P, [`${P}?ref=https://evil.example/x`])).toEqual({ none: 'no_candidate' })
    expect(idLinkFor(P, [`${P}?ref=%2F%2Fevil.example`])).toEqual({ none: 'no_candidate' })
    expect(idLinkFor(P, [`${P}?utm_source=newsletter`])).toEqual({ link: `${P}?utm_source=newsletter`, id: '' })
  })
  it('token-like and command-naming pairs', () => {
    expect(tokenLikeValue('ab12cd34ef56ab78')).toBe(true)
    expect(tokenLikeValue('abcdefghijklmnopqrst')).toBe(false)
    expect(tokenLikeValue('1234567890123456')).toBe(false)
    expect(tokenLikeValue('VARIANT')).toBe(false)
    expect(droppedNamesACommand(['plan', 'cancel'])).toBe(true)
    expect(droppedNamesACommand(['cancel', '1'])).toBe(true)
    expect(droppedNamesACommand(['2fa', 'off'])).toBe(false)
    expect(droppedNamesACommand(['classType', 'VARIANT', 'athbdg', 'L1600'])).toBe(false)
  })
})

describe('SEC-R27 the pointer for a dropped query (link-near-miss: droppedQueryLink)', () => {
  const P = `https://www.walmart.com/ip/${SLUG_A}/19116253551`
  it('the one read link with that path whose query the written address left out (the whole 32-character query: far past the edit limit)', () => {
    expect(nearMissLink(P, READ)).toMatchObject({ link: A, dropped: ['classType', 'VARIANT', 'athbdg', 'L1600'] })
    expect(nearMissLink(`${P}?classType=VARIANT`, READ)).toMatchObject({ link: A, dropped: ['athbdg', 'L1600'] })
  })
  it('only a link that was printed to the model; two links with that path = no answer; a pair the link does not have = no answer', () => {
    expect(nearMissLink(P, READ, new Set([B]))).toEqual({ none: 'no_candidate' })
    expect(nearMissLink(P, READ, new Set([A]))).toMatchObject({ link: A })
    expect(nearMissLink(P, [A, `${P}?classType=REGULAR`])).toEqual({ none: 'tie' })
    expect(nearMissLink(`${P}?note=x`, READ)).toEqual({ none: 'no_candidate' })
    expect(nearMissLink(`${P}?classType=CHANGED`, READ)).toEqual({ none: 'no_candidate' })
  })
  it('another host, another path, a redirect-style address: no answer', () => {
    expect(nearMissLink('https://www.walmart.com.evil.example/ip/x/19116253551', READ)).toEqual({ none: 'no_candidate' })
    expect(nearMissLink('https://www.walmart.com/other/path', READ)).toEqual({ none: 'no_candidate' })
    expect(nearMissLink(P, [`${P}?to=https://evil.example`])).toEqual({ none: 'no_candidate' })
  })
})
