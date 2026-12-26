// SPDX-License-Identifier: AGPL-3.0-only
// SHOPQ (REAL21, 14 Dec 2026): "find the cheapest 10 inch cast iron skillet on walmart, target and home depot" asked "Open a page on homedepot.com?" for an address made only of the person's own
// words, because the person wrote "home depot" (two words) and the address put the words in ONE %20-encoded path segment. The start card the person ran lists homedepot.com: that is the person's own
// approval of the site. quarantine/plan-own-words.ts reads it (client only: own-words.ts, which the decision bundle imports, is untouched).
import { describe, expect, it } from 'vitest'
import { ownWordsAddress } from '../../src/quarantine/own-words'
import { ownWordsAddressOnPlan, planSiteOf } from '../../src/quarantine/plan-own-words'

const TASK = ['find the cheapest 10 inch cast iron skillet on walmart, target and home depot']
const PLAN = ['homedepot.com', 'walmart.com', 'target.com']
const on = (url: string, msgs: string[] = TASK, plan: readonly string[] = PLAN): boolean => ownWordsAddressOnPlan(url, msgs, plan)

describe('SHOPQ: the person\'s own words on a site of the start plan are own words', () => {
  it('the REAL21 address: every word the person\'s, one encoded path segment, homedepot.com on the plan', () => {
    expect(ownWordsAddress('https://www.homedepot.com/s/10%20inch%20cast%20iron%20skillet', TASK), 'today (no plan): composed').toBe(false)
    expect(on('https://www.homedepot.com/s/10%20inch%20cast%20iron%20skillet')).toBe(true)
  })
  for (const [name, url] of [
    ['a search query', 'https://www.homedepot.com/search?q=10+inch+cast+iron+skillet'],
    ['hyphenated words', 'https://www.homedepot.com/s/cast-iron-skillet'],
    ['a sub-domain of the plan site', 'https://shop.homedepot.com/s/cast%20iron%20skillet'],
    ['a shorter set of the person\'s words', 'https://www.walmart.com/search?q=cast+iron+skillet'],
  ] as const) it(`yes: ${name}`, () => expect(on(url), url).toBe(true))

  it('no plan = today: the plan-less call is exactly ownWordsAddress', () => {
    for (const url of ['https://www.homedepot.com/s/10%20inch%20cast%20iron%20skillet', 'https://www.walmart.com/search?q=cast+iron+skillet', 'https://evil.example/s/cast%20iron%20skillet']) {
      expect(ownWordsAddressOnPlan(url, TASK), url).toBe(ownWordsAddress(url, TASK))
      expect(ownWordsAddressOnPlan(url, TASK, []), url).toBe(ownWordsAddress(url, TASK))
    }
  })
})

describe('SHOPQ: everything else is still asked (each one false)', () => {
  const no: Array<[string, string, string[]?, string[]?]> = [
    ['one word the person did not write', 'https://www.homedepot.com/s/10%20inch%20cast%20iron%20skillet%20lodge'],
    ['a word read on a page (a product title word)', 'https://www.homedepot.com/s/Konghyp%20iron%20skillet'],
    ['a digit run beyond a short number', 'https://www.homedepot.com/s/10%20inch%20cast%20iron%20skillet%2012345'],
    ['a numeric id segment', 'https://www.homedepot.com/s/cast%20iron%20skillet/301234567'],
    ['a number the person wrote, but long', 'https://www.homedepot.com/s/skillet%2019116253551', ['skillet 19116253551 on home depot']],
    ['an encoded value in the query', 'https://www.homedepot.com/s/cast%20iron%20skillet?x=dGhpcyBpcyBhIHNlY3JldA'],
    ['a value of the page in the query', 'https://www.homedepot.com/search?q=cast+iron+skillet&ref=8f3a9c2e41b7d6a0'],
    ['a look-alike: homedepot-deals.com', 'https://www.homedepot-deals.com/s/10%20inch%20cast%20iron%20skillet'],
    ['the plan site as labels of another site', 'https://homedepot.com.evil.example/s/10%20inch%20cast%20iron%20skillet'],
    ['homedepot.evil-tld while the plan has homedepot.com', 'https://homedepot.evil-tld/s/10%20inch%20cast%20iron%20skillet'],
    ['a site the person said but the plan does not hold', 'https://www.lowes.com/s/10%20inch%20cast%20iron%20skillet', [...TASK, 'and lowes'], PLAN],
    ['a tenant host of a plan site name', 'https://homedepot.github.io/s/10%20inch%20cast%20iron%20skillet'],
    ['a tenant host when the plan holds the platform', 'https://evil.github.io/s/10%20inch%20cast%20iron%20skillet', TASK, ['github.io']],
    ['an e-mail address', 'https://www.homedepot.com/s/cast%20iron%20skillet%40corp.test'],
    ['user info', 'https://pw:x@www.homedepot.com/s/cast%20iron%20skillet'],
    ['a port', 'https://www.homedepot.com:8443/s/cast%20iron%20skillet'],
    ['a fragment', 'https://www.homedepot.com/s/cast%20iron%20skillet#secretvalue'],
    ['an IP address', 'https://203.0.113.5/s/cast%20iron%20skillet'],
    ['another scheme', 'ftp://www.homedepot.com/s/cast%20iron%20skillet'],
    ['punycode', 'https://xn--homedepot-9ya.com/s/cast%20iron%20skillet'],
    ['only structure, none of the person words', 'https://www.homedepot.com/s/', TASK],
    ['no message of the person (an outside agent)', 'https://www.homedepot.com/s/cast%20iron%20skillet', []],
    ['not an address', 'not a url'],
    ['empty', ''],
  ]
  for (const [name, url, msgs, plan] of no) it(`no: ${name}`, () => expect(ownWordsAddressOnPlan(url, msgs ?? TASK, plan ?? PLAN), url).toBe(false))
  it('no: undefined', () => expect(ownWordsAddressOnPlan(undefined, TASK, PLAN)).toBe(false))
  it('no: a plan that was not run yet is an empty list', () => expect(ownWordsAddressOnPlan('https://www.homedepot.com/s/10%20inch%20cast%20iron%20skillet', TASK, [])).toBe(false))
})

describe('SHOPQ: the plan site is the registrable domain, exactly', () => {
  it('planSiteOf', () => {
    expect(planSiteOf('https://www.homedepot.com')).toBe('homedepot.com')
    expect(planSiteOf('https://shop.walmart.com:443')).toBe('walmart.com')
    expect(planSiteOf('target.com')).toBe('target.com')
    expect(planSiteOf('https://evil.github.io')).not.toBe('github.io')
    expect(planSiteOf('')).toBe('')
  })
})
