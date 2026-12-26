// SPDX-License-Identifier: AGPL-3.0-only
// OWN1 (SEC-D4): quarantine/plan-own-words.ts, the yes / no answer "are these the person's own words" for an address whose search parameter has a NAME the module does not know ("searchTerm").
// The VALUE decides (the same test as ?q=); the NAME is asked of the caller last; without a caller's answer nothing changes.
import { describe, expect, it } from 'vitest'
import { ownWordsAddress } from '../../src/quarantine/own-words'
import { ownWordsAddressOnPlan, searchKeyParts } from '../../src/quarantine/plan-own-words'

const TASK = ['find the cheapest 10 inch cast iron skillet on walmart, target and home depot']
const PLAN = ['homedepot.com', 'walmart.com', 'target.com']
const yes = (name: string): boolean => true
const asked: string[] = []
const spy = (name: string, origin: string): boolean => { asked.push(`${name}@${origin}`); return true }
const on = (url: string, key: ((n: string, o: string) => boolean) | undefined = yes, msgs: string[] = TASK, plan: readonly string[] = PLAN): boolean => ownWordsAddressOnPlan(url, msgs, plan, key)

describe('OWN1: the value decides, the name is the caller\'s answer', () => {
  it('REAL28: target.com/s?searchTerm=<the words> is false today and with no answer, true with the caller\'s yes', () => {
    const url = 'https://www.target.com/s?searchTerm=10+inch+cast+iron+skillet'
    expect(ownWordsAddress(url, TASK), 'own-words.ts alone').toBe(false)
    expect(ownWordsAddressOnPlan(url, TASK, PLAN), 'no caller answer: exactly today').toBe(false)
    expect(on(url, () => false), 'the caller says no').toBe(false)
    expect(on(url)).toBe(true)
    expect(on('https://www.target.com/s?searchTerm=10%20inch%20cast%20iron%20skillet')).toBe(true)
  })
  it('the references: ?q= and a plain path are true without any caller answer, and the caller is not asked for them', () => {
    asked.length = 0
    expect(on('https://www.target.com/s?q=10+inch+cast+iron+skillet', spy)).toBe(true)
    expect(on('https://www.target.com/s/cast+iron+skillet', spy)).toBe(true)
    expect(on('https://www.target.com/s?cast_iron_skillet=', spy), 'words only in the name: judged as today (own-words.ts), no name asked').toBe(true)
    expect(asked, 'nothing needed an unknown name').toEqual([])
  })
  it('the caller is asked the exact name and the exact origin, last, once the rewritten address already passed', () => {
    asked.length = 0
    expect(on('https://www.target.com/s?searchTerm=10+inch+cast+iron+skillet', spy)).toBe(true)
    expect(asked).toEqual(['searchTerm@https://www.target.com'])
    asked.length = 0
    expect(on('https://www.target.com/s?searchTerm=10+inch+cast+iron+skillet+lodge', spy), 'one word added').toBe(false)
    expect(asked, 'the value failed first: the caller is never asked').toEqual([])
  })
  it('works for the site the person named (no plan at all): own-words.ts decides the site, the value the rest', () => {
    expect(on('https://www.target.com/s?searchTerm=cast+iron+skillet', yes, ['find a cast iron skillet on target.com'], [])).toBe(true)
    expect(on('https://www.target.com/s?searchTerm=cast+iron+skillet', yes, ['find a cast iron skillet'], []), 'a site nobody named').toBe(false)
  })
  const NO: Array<[string, string]> = [
    ['a word the person did not write', 'https://www.target.com/s?searchTerm=10+inch+cast+iron+skillet+lodge'],
    ['two pairs that hold the person\'s words', 'https://www.target.com/s?searchTerm=cast+iron&other=skillet+inch'],
    ['a data pair beside the words', 'https://www.target.com/s?searchTerm=cast+iron+skillet&token=8f3a9c2e41b7d6a0'],
    ['an id pair beside the words', 'https://www.target.com/s?searchTerm=cast+iron+skillet&id=301234567'],
    ['a tracking pair beside the words (judged as today)', 'https://www.target.com/s?searchTerm=cast+iron+skillet&utm_source=mail'],
    ['another site', 'https://www.evil.example/s?searchTerm=cast+iron+skillet'],
    ['the plan site as labels of another site', 'https://target.com.evil.example/s?searchTerm=cast+iron+skillet'],
    ['a look-alike', 'https://www.target-deals.com/s?searchTerm=cast+iron+skillet'],
    ['a digit run in the value', 'https://www.target.com/s?searchTerm=cast+iron+skillet+12345'],
    ['a long number the person wrote', 'https://www.target.com/s?searchTerm=skillet+19116253551'],
    ['an e-mail', 'https://www.target.com/s?searchTerm=cast+iron+skillet%40corp.test'],
    ['an encoded value', 'https://www.target.com/s?searchTerm=dGhpcyBpcyBhIHNlY3JldA'],
    ['no word of the person in the value', 'https://www.target.com/s?searchTerm=search+page'],
    ['a name with a digit', 'https://www.target.com/s?search2term=cast+iron+skillet'],
    ['a name with a dot', 'https://www.target.com/s?search.term=cast+iron+skillet'],
    ['a name of four parts', 'https://www.target.com/s?my_search_term_here=cast+iron+skillet'],
    ['a name longer than 24 letters', 'https://www.target.com/s?abcdefghijklmnopqrstuvwxy=cast+iron+skillet'],
    ['user info', 'https://pw:x@www.target.com/s?searchTerm=cast+iron+skillet'],
    ['a port', 'https://www.target.com:8443/s?searchTerm=cast+iron+skillet'],
    ['a fragment', 'https://www.target.com/s?searchTerm=cast+iron+skillet#secretvalue'],
    ['a path segment that is not the person\'s', 'https://www.target.com/s/lodge?searchTerm=cast+iron+skillet'],
    ['another scheme', 'ftp://www.target.com/s?searchTerm=cast+iron+skillet'],
  ]
  for (const [name, url] of NO) it(`no: ${name}`, () => expect(on(url), url).toBe(false))
  it('no: no message of the person (an outside agent)', () => expect(on('https://www.target.com/s?searchTerm=cast+iron+skillet', yes, [])).toBe(false))
  it('no: an address of the person\'s words that are themselves an e-mail address or a long number (private words stay private)', () => {
    expect(on('https://www.target.com/s?searchTerm=jane.doe%40example.test', yes, ['order for jane.doe@example.test'])).toBe(false)
    expect(on('https://www.target.com/s?searchTerm=4111111111111111', yes, ['my card is 4111111111111111'])).toBe(false)
  })
})

describe('OWN1: searchKeyParts', () => {
  it('the parts of a word-like name', () => {
    expect(searchKeyParts('searchTerm')).toEqual(['search', 'Term'])
    expect(searchKeyParts('search_query')).toEqual(['search', 'query'])
    expect(searchKeyParts('keyword')).toEqual(['keyword'])
    expect(searchKeyParts('k')).toEqual(['k'])
    expect(searchKeyParts('a-b-c')).toEqual(['a', 'b', 'c'])
  })
  for (const bad of ['', 'a1', '1a', 'a.b', 'a b', 'a__b', '_a', 'a_', 'a-b-c-d', 'x'.repeat(25), 'séarch', 'a=b']) it(`undefined: ${JSON.stringify(bad)}`, () => expect(searchKeyParts(bad)).toBeUndefined())
})
