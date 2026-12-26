// SPDX-License-Identifier: AGPL-3.0-only
// FIX30 (REVIEW9 R9-02): a same-site GET form with one text control is a SEARCH only when the device's own tags do not say its action changes something. The free-search allowance reads the same address
// tags as a link / a navigation (policy/tags/matcher.ts `hrefSideEffect`); no address list of its own.
import { describe, expect, it } from 'vitest'
import type { ActionFacts } from '../../src/contracts'
import { isSiteSearch } from '../../src/policy/site-search'

const SHOP = 'https://shop.test'
const typed = (action: string): ActionFacts => ({
  name: 'act',
  kind: 'type',
  effect: 'write',
  url: `${SHOP}/`,
  text: 'headset',
  target: { ref: 'e1', resolved: true, role: 'textbox', tagName: 'input', inputType: 'text', name: 'Find', isTextEntry: true, formMethod: 'get', formAction: action, formLoneText: true },
} as unknown as ActionFacts)

describe('FIX30 R9-02: the form\'s own address decides whether a lone text box is a search', () => {
  it('the usual search addresses stay free', () => {
    for (const a of ['/find', '/search', '/s', '/w/index.php', '/results', '/catalog/search', '/']) expect(isSiteSearch(typed(`${SHOP}${a}`)), a).toBe(true)
  })
  it('an address the device tags as changing something is a submit, not a search', () => {
    const got = Object.fromEntries(['/cart/add', '/basket/add', '/unsubscribe', '/account/delete', '/logout', '/transfer', '/send', '/buy'].map((a) => [a, isSiteSearch(typed(`${SHOP}${a}`))]))
    console.log('FIX30 R9-02 not-a-search (false = held):', JSON.stringify(got))
    for (const a of ['/cart/add', '/unsubscribe', '/account/delete', '/logout']) expect(got[a], a).toBe(false)
  })
})
