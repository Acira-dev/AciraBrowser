// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13c (REAL53): the rules that tell a later text of a run from the answer the person has started to read.
import { describe, expect, it } from 'vitest'
import { heldFrom, isAnswerLike, relate, repeats } from './heldAnswer'

const LIST = 'Here is what each shop sells it for:\n' + Array.from({ length: 8 }, (_, i) => `${i + 1}. Fernhill Coffee item ${i + 1}, free delivery over twenty dollars`).join('\n')

describe('isAnswerLike', () => {
  it('a list or a long block is an answer; a line of narration is not', () => {
    expect(isAnswerLike(LIST)).toBe(true)
    expect(isAnswerLike('Opening the second shop to read its delivery fee.')).toBe(false)
    expect(isAnswerLike('I will now open each of the three shops one after the other and read the price of the bag, then the delivery fee, and compare them.')).toBe(false) // one block under 400 characters
    expect(isAnswerLike('x'.repeat(420))).toBe(true)
    expect(isAnswerLike('')).toBe(false)
  })
})

describe('relate: a later text against the held one', () => {
  it('its start, or what continues it, is the same text; too little of it is undecided', () => {
    expect(relate(LIST, '')).toBe('undecided')
    expect(relate(LIST, LIST.slice(0, 40))).toBe('same')
    expect(relate(LIST, LIST + '\n\nThe cheapest is Fernhill.')).toBe('same')
    expect(relate(LIST, 'I could')).toBe('undecided')
  })
  it('the same words written again with a few changed are the same text', () => {
    const again = LIST.replace('Here is what', 'Here is exactly what').replace('item 5', 'item five')
    expect(relate(LIST, again.slice(0, 200))).toBe('same')
    expect(relate(LIST, again, true)).toBe('same')
  })
  it('another text is different once enough of it is written', () => {
    const other = 'I could not open the second shop, so the table above is for two of the three shops only; ask me to try that one again later if you need it.'
    expect(relate(LIST, other.slice(0, 20))).toBe('undecided')
    expect(relate(LIST, other.slice(0, 100))).toBe('different')
    expect(relate(LIST, other, true)).toBe('different')
  })
})

describe('repeats: the final text against the held one', () => {
  it('a continuation, a rewrite that keeps most lines, and the same text repeat it; another text does not', () => {
    expect(repeats(LIST, LIST)).toBe(true)
    expect(repeats(LIST, LIST + '\n\nThe cheapest is Fernhill.')).toBe(true)
    expect(repeats(LIST, 'A new first sentence that is not in the list at all.\n' + LIST.split('\n').slice(1).join('\n'))).toBe(true)
    expect(repeats(LIST, 'I could not open the second shop, so the table above is for two of the three shops only; ask me to try that one again.')).toBe(false)
  })
})

describe('heldFrom: the answer that was held, found again from the saved text parts', () => {
  const t = (key: string, text: string, done = true) => ({ key, text, done })
  it('is the first answer-like text; a repeat takes its words, a different text and the narration are left out', () => {
    expect(heldFrom([t('a', 'Opening the page.'), t('b', LIST), t('c', 'Reading again.')])?.seg.key).toBe('b')
    const fixed = LIST.replace('item 3,', 'item 3 (corrected),')
    expect(heldFrom([t('b', LIST), t('c', 'Opening the next shop.'), t('d', fixed)])?.text).toBe(fixed) // a complete repeat: exactly its words
    expect(heldFrom([t('b', LIST), t('d', LIST.slice(0, 60), false)])?.text).toBe(LIST) // half written and shorter: the held words stay
    expect(heldFrom([t('b', LIST), t('d', 'I could not open the second shop, so the table above is for two of the three shops only; ask me again later.')])?.text).toBe(LIST)
  })
  it('is nothing when no text is an answer', () => {
    expect(heldFrom([t('a', 'Opening the page.'), t('b', 'Reading again.')])).toBeUndefined()
    expect(heldFrom([])).toBeUndefined()
  })
})
