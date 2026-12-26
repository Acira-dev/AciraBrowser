// SPDX-License-Identifier: AGPL-3.0-only
// target-lexicon.ts tokenize(): camelCase / PascalCase names are split into whole words (the earlier version lowercased first, which made the split a no-op).
import { describe, expect, it } from 'vitest'
import { classifyTargetName, tokenize } from '../../src/quarantine/target-lexicon'

describe('target lexicon tokenizer', () => {
  it('splits camelCase and PascalCase names into whole words and keeps the unsplit lowercase form', () => {
    expect(tokenize('SendMessage')).toEqual(expect.arrayContaining(['send', 'message', 'sendmessage']))
    expect(tokenize('placeOrderNow')).toEqual(expect.arrayContaining(['place', 'order', 'now']))
    expect(tokenize('LogIn')).toEqual(expect.arrayContaining(['log', 'in', 'login']))
    expect(tokenize('HTMLButtonElement')).toEqual(expect.arrayContaining(['html', 'button', 'element']))
    expect(tokenize('show-more_items')).toEqual(['show', 'more', 'items'])
  })

  it('classifies camelCase control names: SendMessage is a send, ShowMore is benign, resendable is still not a send', () => {
    expect(classifyTargetName('SendMessage')).toBe('send')
    expect(classifyTargetName('showMore')).toBe('benign')
    expect(classifyTargetName('PlaceOrder')).toBe('purchase')
    expect(classifyTargetName('DeleteAccount')).toBe('destructive')
    expect(classifyTargetName('LogIn')).toBe('auth')
    expect(classifyTargetName('resendable')).toBe('none')
    expect(classifyTargetName('')).toBe('unnamed')
  })

  it('keeps the old behaviour for ordinary labels', () => {
    expect(classifyTargetName('Place order')).toBe('purchase')
    expect(classifyTargetName('Noise Cancellation')).toBe('none')
    expect(classifyTargetName('Search orders')).toBe('benign')
    expect(classifyTargetName('Show more')).toBe('benign')
  })
})
