// SPDX-License-Identifier: AGPL-3.0-only
// S2 (RU-2): what the Rules UI saves for a picked element.
import { describe, expect, it } from 'vitest'
import { matcherForPick, pickIsIdentifiable } from './model'

describe('element pick -> rule matcher (RU-2)', () => {
  it('escapes a page-controlled name so "*" is never a catch-all, and keeps stable attributes', () => {
    expect(matcherForPick({ origin: 'https://shop.example', role: 'button', name: 'Delete *all*?', attrs: { testId: 'del' } })).toEqual({
      origin: 'https://shop.example',
      role: 'button',
      namePattern: 'Delete ?all??',
      attrs: { testId: 'del' },
    })
  })

  it('an unnamed element with nothing stable is not saveable; a test id or a link makes it saveable', () => {
    expect(pickIsIdentifiable({ origin: 'https://shop.example', role: 'button', name: '' })).toBe(false)
    expect(pickIsIdentifiable({ origin: 'https://shop.example', role: 'button', name: '  ', identifiable: false })).toBe(false)
    expect(pickIsIdentifiable({ origin: 'https://shop.example', role: 'button', name: '', attrs: { testId: 'trash' } })).toBe(true)
    expect(pickIsIdentifiable({ origin: 'https://shop.example', role: 'link', name: '', urlPath: '/account' })).toBe(true)
    expect(matcherForPick({ origin: 'https://shop.example', role: 'button', name: '', attrs: { testId: 'trash' } })).not.toHaveProperty('namePattern')
  })
})
