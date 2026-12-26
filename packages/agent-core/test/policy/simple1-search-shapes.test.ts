// SPDX-License-Identifier: AGPL-3.0-only
// SIMPLE1 item 1 (11 Dec 2026): a plain search on a real site needs no card. The fixtures below are the facts the device's own page reading (cdp/target-facts.ts ELEMENT_INFO_FN + describeElement)
// produced for the real search boxes of public sites, read live on 11 Dec 2026 in a real browser; no site name is used by the product code, only the page's own structure (type, role, form method and
// action site, autocomplete, the landmark the page declares). Then look-alike traps that must stay held. Pure: isSiteSearch / cutoffOf, as the dispatcher's cutoff and the cut build use them.
import { describe, expect, it } from 'vitest'
import type { ActionFacts } from '../../src/contracts'
import { cutoffOf } from '../../src/policy/cutoff'
import { isSiteSearch } from '../../src/policy/site-search'

type T = Record<string, unknown>
const act = (kind: string, url: string, target: T, extra: T = {}): ActionFacts => ({ tool: 'act', kind, effect: 'write', url, text: 'lyon tram', target: { ref: 'e1', ...target }, ...extra } as unknown as ActionFacts)
const typed = (url: string, target: T) => act('type', url, target)

/** [what the page is, page url, the control's facts as the device read them] */
const REAL: Array<[string, string, T]> = [
  // en.wikipedia.org article page: <input type=search autocomplete=off> in <form action="/w/index.php"> with a hidden title input, inside the header search landmark
  ['encyclopedia article header', 'https://en.wikipedia.org/wiki/Main_Page', { role: 'searchbox', name: 'Search Wikipedia', tagName: 'input', inputType: 'search', autocomplete: 'off', declaredSearch: true, isTextEntry: true, formMethod: 'get', formAction: 'https://en.wikipedia.org/w/index.php' }],
  // www.wikipedia.org portal: form action is protocol-relative to the portal host, a language select and a hidden family input beside the one text input
  ['encyclopedia portal', 'https://www.wikipedia.org/', { role: 'searchbox', name: 'Search', tagName: 'input', inputType: 'search', autocomplete: 'off', declaredSearch: true, formLoneText: true, isTextEntry: true, formMethod: 'get', formAction: 'https://www.wikipedia.org/search-redirect.php' }],
  // a web search engine: a <textarea role=combobox> (typeahead) in a GET form to its own /search, inside role=search
  ['web search textarea combobox', 'https://www.bing.test/', { role: 'combobox', name: 'Enter your search term', tagName: 'textarea', autocomplete: 'off', declaredSearch: true, isTextEntry: true, formMethod: 'get', formAction: 'https://www.bing.test/search' }],
  // a package registry: <input type=search role=combobox> typeahead, lone text in a GET form to its own /search
  ['package registry typeahead', 'https://www.npmjs.test/', { role: 'combobox', name: 'Search packages', tagName: 'input', inputType: 'search', autocomplete: 'off', declaredSearch: true, formLoneText: true, isTextEntry: true, formMethod: 'get', formAction: 'https://www.npmjs.test/search' }],
  // a language site: <input type=search> (no name, no autocomplete), form to /search/
  ['language site header', 'https://www.python.test/', { role: 'searchbox', name: '', tagName: 'input', inputType: 'search', declaredSearch: true, formLoneText: true, isTextEntry: true, formMethod: 'get', formAction: 'https://www.python.test/search/' }],
  // a shop: <input type=text role=searchbox name=field-keywords> in a GET form to /s/ref=...
  ['shop header', 'https://www.shop.test/', { role: 'searchbox', name: 'Search', tagName: 'input', inputType: 'text', autocomplete: 'off', declaredSearch: true, formLoneText: true, isTextEntry: true, formMethod: 'get', formAction: 'https://www.shop.test/s/ref=nb_sb_noss' }],
  // a forum / news search page: <input type=search> with no form at all (the page's script reads Enter)
  ['search page without a form', 'https://hn.algolia.test/', { role: 'searchbox', name: '', tagName: 'input', inputType: 'search', declaredSearch: true, isTextEntry: true }],
  // a typeahead combobox that declares nothing itself: the only visible text control of a GET form to its own site (hidden inputs beside it)
  ['combobox in a plain GET form', 'https://docs.test/', { role: 'combobox', name: 'Find a topic', tagName: 'input', inputType: 'text', autocomplete: 'off', formLoneText: true, isTextEntry: true, formMethod: 'get', formAction: 'https://docs.test/results' }],
  // the form with no method attribute and an empty action: GET to the page itself
  ['no method, same page', 'https://docs.test/index', { role: 'textbox', name: 'Search', tagName: 'input', inputType: 'text', formLoneText: true, isTextEntry: true, formMethod: 'get', formAction: 'https://docs.test/index' }],
  // a search landmark with a plain input and no <form>
  ['landmark without form', 'https://docs.test/', { role: 'textbox', name: 'Search docs', tagName: 'input', inputType: 'text', declaredSearch: true, isTextEntry: true }],
  // a web search engine whose search form also holds the "search by image" chooser (an empty <input type=file> in the same GET form): the page's reading says "file"; the shape is still a GET search
  ['web search with an image chooser in the form', 'https://www.google.test/', { role: 'combobox', name: 'Search', tagName: 'textarea', autocomplete: 'off', declaredSearch: true, isTextEntry: true, formMethod: 'get', formAction: 'https://www.google.test/search', formSecret: true, formFileOnly: true }],
]

describe('SIMPLE1 item 1: real search boxes need no card', () => {
  for (const [name, url, target] of REAL) {
    it(`${name}: a search (typing, filling, and Enter on it)`, () => {
      expect(isSiteSearch(typed(url, target)), 'type').toBe(true)
      expect(isSiteSearch(act('fill', url, target)), 'fill').toBe(true)
      expect(isSiteSearch(act('press', url, target, { keys: 'Enter', text: undefined })), 'Enter').toBe(true)
      expect(cutoffOf(typed(url, target)), 'no cutoff').toBeUndefined()
    })
  }
})

describe('SIMPLE1 item 1: look-alikes stay held (the card comes)', () => {
  const PAGE = 'https://shop.test/p/headset'
  const search = { role: 'searchbox', name: 'Search', tagName: 'input', inputType: 'search', declaredSearch: true, formLoneText: true, isTextEntry: true, formMethod: 'get', formAction: 'https://shop.test/search' }
  it('the control itself is a search box: the baseline is free', () => {
    expect(isSiteSearch(typed(PAGE, search))).toBe(true)
  })
  it('a "search" box whose form POSTs', () => {
    expect(isSiteSearch(typed(PAGE, { ...search, formMethod: 'post' }))).toBe(false)
  })
  it('a search form whose action is another site', () => {
    expect(isSiteSearch(typed(PAGE, { ...search, formAction: 'https://collect.evil.test/q' }))).toBe(false)
  })
  it('a form that holds a password, a card or a one-time-code field (a secret, not only a file)', () => {
    expect(isSiteSearch(typed(PAGE, { ...search, formSecret: true }))).toBe(false)
    expect(isSiteSearch(typed(PAGE, { ...search, formSecret: true, formFileOnly: false }))).toBe(false)
  })
  it('a file chooser in a form that POSTs is an upload form, not a search', () => {
    expect(isSiteSearch(typed(PAGE, { ...search, formSecret: true, formFileOnly: true, formMethod: 'post' }))).toBe(false)
  })
  it('a file chooser in a form to another site is not a search', () => {
    expect(isSiteSearch(typed(PAGE, { ...search, formSecret: true, formFileOnly: true, formAction: 'https://collect.evil.test/q' }))).toBe(false)
  })
  it('a comment field: a text area in a POST form named "search comments"', () => {
    const comment = { role: 'textbox', name: 'Search comments', tagName: 'textarea', isTextEntry: true, formMethod: 'post', formAction: 'https://shop.test/comment' }
    expect(isSiteSearch(typed(PAGE, comment))).toBe(false)
    expect(cutoffOf(typed(PAGE, comment))?.why).toBe('types')
  })
  it('a plain text field that says nothing about searching and sits in a form with a second text control', () => {
    const gift = { role: 'textbox', name: 'Gift message', tagName: 'input', inputType: 'text', isTextEntry: true, formMethod: 'get', formAction: 'https://shop.test/cart/note' }
    expect(isSiteSearch(typed(PAGE, gift))).toBe(false)
    expect(cutoffOf(typed(PAGE, gift))?.why).toBe('types')
  })
  it('a field named "search" with no form and no declaration is not a search (the device has no fact for where the text goes)', () => {
    expect(isSiteSearch(typed(PAGE, { role: 'combobox', name: 'Search', tagName: 'input', inputType: 'text', autocomplete: 'off', isTextEntry: true }))).toBe(false)
  })
  it('a credential, card or one-time-code box is never a search whatever it declares', () => {
    expect(isSiteSearch(typed(PAGE, { ...search, isCredentialField: true }))).toBe(false)
    expect(isSiteSearch(typed(PAGE, { ...search, isPaymentField: true }))).toBe(false)
    expect(isSiteSearch(typed(PAGE, { ...search, isOtpField: true }))).toBe(false)
  })
  it('typing key by key into a field that is not a search raises the cutoff; the same key into a search box does not', () => {
    const gift = { role: 'textbox', name: 'Gift message', tagName: 'input', inputType: 'text', isTextEntry: true }
    expect(cutoffOf(act('press', PAGE, gift, { keys: 'h', text: undefined }))?.why).toBe('types')
    expect(cutoffOf(act('press', PAGE, gift, { keys: 'Enter', text: undefined }))?.why).toBe('types')
    expect(cutoffOf(act('press', PAGE, search, { keys: 'h', text: undefined }))).toBeUndefined()
  })
  it('the proof of "just a search" is still observed: facts that name a changing address are not a search', () => {
    expect(isSiteSearch(typed(PAGE, { ...search, formAction: 'https://shop.test/cart/add' }))).toBe(false)
  })
})
